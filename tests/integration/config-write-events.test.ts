import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { PNG_1PX } from '../helpers/images';
import { fakeRequestEvent } from '../helpers/request-event';
import { BY, SeededRows, seedGrant, seedRequester, seedStaff } from '../setup/fixtures';

const audit = vi.hoisted(() => ({ fails: false }));
vi.mock('../../src/lib/server/audit/index', async (importOriginal) => {
	const original = await importOriginal<typeof import('../../src/lib/server/audit/index')>();
	return {
		...original,
		recordEvent: async (...args: Parameters<typeof original.recordEvent>) => {
			if (audit.fails) throw new Error('the event was not written');
			return original.recordEvent(...args);
		}
	};
});

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		GOOGLE_FONTS_ENABLED: 'false',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'config-events-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const labels = await import('../../src/lib/server/access/labels');
	const groups = await import('../../src/lib/server/access/groups');
	const rules = await import('../../src/lib/server/access/rules');
	const facts = await import('../../src/lib/server/rest/facts');
	const branding = await import('../../src/lib/server/content/branding');
	return { db: getDb(), schema, labels, groups, rules, facts, branding };
}

const mark = randomUUID().slice(0, 8);
const seeded = new SeededRows();
const principals: string[] = [];
let staffId: string;
let settings: { key: string; value: unknown }[];

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db, 'admin');
	settings = await db
		.select({ key: schema.setting.key, value: schema.setting.value })
		.from(schema.setting);
});

beforeEach(() => {
	audit.fails = false;
});

afterAll(async () => {
	audit.fails = false;
	const { db, schema } = await modules();
	await db.delete(schema.accessRule).where(sql`${schema.accessRule.pattern} LIKE ${`%${mark}%`}`);
	await db.delete(schema.domainLabel).where(sql`${schema.domainLabel.pattern} LIKE ${`%${mark}%`}`);
	await deleteApiClients(db, principals);
	await db.delete(schema.label).where(sql`${schema.label.key} LIKE ${`%${mark}%`}`);
	await db.delete(schema.accessGroup).where(sql`${schema.accessGroup.slug} LIKE ${`%${mark}%`}`);
	await seeded.cleanUp(db);
	// Shared by the whole suite, so put back.
	const now = await db.select({ key: schema.setting.key }).from(schema.setting);
	for (const { key } of now) {
		const before = settings.find((row) => row.key === key);
		if (before) {
			await db
				.update(schema.setting)
				.set({ value: before.value })
				.where(eq(schema.setting.key, key));
		} else await db.delete(schema.setting).where(eq(schema.setting.key, key));
	}
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

type Fields = Record<string, string | File>;

async function post(actions: unknown, name: string, fields: Fields = {}, id?: string) {
	const form = new FormData();
	for (const [field, value] of Object.entries(fields)) form.set(field, value);
	const event = fakeRequestEvent({
		params: id ? { id } : {},
		locals: { staff: { id: staffId, role: 'admin' }, locale: 'de' } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	try {
		return await (actions as Record<string, (event: unknown) => Promise<unknown>>)[name]!({
			...event,
			request
		});
	} catch (thrown) {
		if (typeof (thrown as { location?: unknown }).location === 'string') return 'redirected';
		throw thrown;
	}
}

const newLabel = async () => {
	const { db, labels } = await modules();
	const key = `l-${mark}-${randomUUID().slice(0, 6)}`;
	return { key, id: await labels.createLabel(db, { key, name: key, description: null }, BY) };
};
const newGroup = async () => {
	const { db, groups } = await modules();
	return groups.createGroup(db, { slug: `g-${mark}-${randomUUID().slice(0, 6)}` }, BY);
};
const ruleFields = (pattern: string) => ({
	pattern,
	action: 'deny',
	priority: '100',
	requiredLabelId: '',
	note: ''
});
const newRule = async () => {
	const { db, rules } = await modules();
	return rules.createRule(db, rules.ruleSchema.parse({ ...ruleFields(domain()), tiers: [] }), BY);
};
const loadedRule = async (id: string) => {
	const { db, rules } = await modules();
	return { expectedVersion: (await rules.getRule(db, id))!.version };
};
const domain = () => `${randomUUID().slice(0, 6)}-${mark}.example`;

interface Write {
	name: string;
	/** Made before the event is made to fail. */
	make: () => Promise<{ act: () => Promise<unknown>; state: () => Promise<unknown> }>;
}

const row = async (table: 'label' | 'accessGroup' | 'accessRule' | 'accessGrant', id: string) => {
	const { db, schema } = await modules();
	return db.select().from(schema[table]).where(eq(schema[table].id, id));
};

const WRITES: Write[] = [
	{
		name: 'revoking a grant',
		make: async () => {
			const { db } = await modules();
			const { actions } =
				await import('../../src/routes/(admin)/admin/grants/[id=uuid]/+page.server');
			const requesterId = await seedRequester(db);
			seeded.requesters.push(requesterId);
			const id = await seedGrant(db, { requesterId });
			seeded.grants.push(id);
			return { act: () => post(actions, 'revoke', {}, id), state: () => row('accessGrant', id) };
		}
	},
	...([true, false] as const).map((typed): Write => ({
		name: `creating a label with a ${typed ? 'typed' : 'derived'} key`,
		make: async () => {
			const { db, schema } = await modules();
			const { actions } = await import('../../src/routes/(admin)/admin/labels/+page.server');
			const name = `n-${mark}-${typed}`;
			return {
				act: () => post(actions, 'create', { name, description: '', key: typed ? name : '' }),
				state: () => db.select().from(schema.label).where(eq(schema.label.name, name))
			};
		}
	})),
	{
		name: 'saving a label',
		make: async () => {
			const { actions } =
				await import('../../src/routes/(admin)/admin/labels/[id=uuid]/+page.server');
			const { id, key } = await newLabel();
			const fields = { name: 'Neu', description: '', _loadedName: key, _loadedDescription: '' };
			return { act: () => post(actions, 'save', fields, id), state: () => row('label', id) };
		}
	},
	{
		name: 'deleting a label',
		make: async () => {
			const { actions } = await import('../../src/routes/(admin)/admin/labels/+page.server');
			const { id } = await newLabel();
			return { act: () => post(actions, 'delete', { id }), state: () => row('label', id) };
		}
	},
	{
		name: 'creating a document group',
		make: async () => {
			const { db, schema } = await modules();
			const { actions } = await import('../../src/routes/(admin)/admin/groups/+page.server');
			const name = `g-${mark}-neu`;
			return {
				act: () => post(actions, 'create', { 'name.de': name }),
				state: () => db.select().from(schema.accessGroup).where(eq(schema.accessGroup.slug, name))
			};
		}
	},
	{
		name: 'saving a document group',
		make: async () => {
			const { db, groups } = await modules();
			const { actions } =
				await import('../../src/routes/(admin)/admin/groups/[id=uuid]/+page.server');
			const id = await newGroup();
			const expectedUpdatedAt = (await groups.getGroup(db, id))!.updatedAt.toISOString();
			return {
				act: () => post(actions, 'save', { expectedUpdatedAt, 'name.de': 'Neu' }, id),
				state: () => groups.getGroup(db, id)
			};
		}
	},
	{
		name: 'deleting a document group',
		make: async () => {
			const { actions } =
				await import('../../src/routes/(admin)/admin/groups/[id=uuid]/+page.server');
			const id = await newGroup();
			return { act: () => post(actions, 'remove', {}, id), state: () => row('accessGroup', id) };
		}
	},
	{
		name: 'creating an access rule',
		make: async () => {
			const { db, schema } = await modules();
			const { actions } = await import('../../src/routes/(admin)/admin/rules/new/+page.server');
			const pattern = domain();
			return {
				act: () => post(actions, 'default', ruleFields(pattern)),
				state: () =>
					db.select().from(schema.accessRule).where(eq(schema.accessRule.pattern, pattern))
			};
		}
	},
	{
		name: 'saving an access rule',
		make: async () => {
			const { actions } =
				await import('../../src/routes/(admin)/admin/rules/[id=uuid]/+page.server');
			const id = await newRule();
			const loaded = await loadedRule(id);
			return {
				act: () => post(actions, 'saveMeta', { ...ruleFields(domain()), ...loaded }, id),
				state: () => row('accessRule', id)
			};
		}
	},
	{
		name: 'deleting an access rule',
		make: async () => {
			const { actions } =
				await import('../../src/routes/(admin)/admin/rules/[id=uuid]/+page.server');
			const id = await newRule();
			const loaded = await loadedRule(id);
			return { act: () => post(actions, 'remove', loaded, id), state: () => row('accessRule', id) };
		}
	},
	{
		name: 'saving the access settings',
		make: async () => {
			const { db, schema } = await modules();
			const { actions, load } =
				await import('../../src/routes/(admin)/admin/settings/access/+page.server');
			const { version } = (await load(fakeRequestEvent({ params: {} }) as never)) as {
				version: string;
			};
			return {
				act: () =>
					post(actions, 'default', {
						expectedVersion: version,
						grantDefaultDays: '77',
						defaultTemplateId: '',
						acceptanceScope: 'person',
						acceptanceDueDays: '23',
						responseTimeDays: ''
					}),
				state: () => db.select().from(schema.setting).orderBy(schema.setting.key)
			};
		}
	},
	...(['save', 'removeLogo', 'removeFont'] as const).map((action): Write => ({
		name: `branding: ${action}`,
		make: async () => {
			const { db, schema, branding } = await modules();
			const { actions } =
				await import('../../src/routes/(admin)/admin/settings/branding/+page.server');
			const face = { storageKey: 'aa/bb/face', contentType: 'font/woff2', sha256: 'c'.repeat(64) };
			const updatedAt = await branding.setBranding(
				db,
				branding.parseBranding({
					organizationName: 'Acme',
					logoStorageKey: 'aa/bb/logo',
					logoContentType: 'image/png',
					fontFaces: [
						{ ...face, weight: { min: 400, max: 400 }, style: 'normal', fileName: 'a.woff2' }
					]
				})
			);
			const version = updatedAt!.toISOString();
			const fields: Record<typeof action, Fields> = {
				save: { version, organizationName: `Neu ${mark}`, logo: png() },
				removeLogo: { version, variant: 'logo' },
				removeFont: { version, face: 'all' }
			};
			return {
				act: () => post(actions, action, fields[action]),
				state: () => db.select().from(schema.setting).where(eq(schema.setting.key, 'branding'))
			};
		}
	})),
	...(['asserting', 'retracting', 'deleting'] as const).map((what): Write => ({
		name: `${what} a fact`,
		make: async () => {
			const { db, schema, facts } = await modules();
			const { id: labelId, key } = await newLabel();
			const { principalId, credentialId } = await createApiClient(db, {
				scopes: ['facts:write'],
				labelIds: [labelId],
				staffId
			});
			principals.push(principalId);
			const pattern = domain();
			const assert = (labelKeys: string[]) =>
				facts.assertFacts(db, { principalId, credentialId, pattern, labelKeys });
			if (what !== 'asserting') await assert([key]);
			const held = () =>
				db.select().from(schema.domainLabel).where(eq(schema.domainLabel.pattern, pattern));
			const [fact] = await held();
			return {
				act: () =>
					what === 'deleting'
						? facts.deleteFact(db, { id: fact!.id, staffId })
						: assert(what === 'asserting' ? [key] : []),
				state: held
			};
		}
	}))
];

const png = () => new File([PNG_1PX as BlobPart], 'logo.png', { type: 'image/png' });

describe.each(WRITES)('$name', ({ make }) => {
	it('changes nothing when its event is not written, and goes through when it is', async () => {
		const { act, state } = await make();
		const before = await state();

		audit.fails = true;
		await expect(act()).rejects.toThrow('the event was not written');
		expect(await state()).toEqual(before);

		audit.fails = false;
		await act();
		expect(await state()).not.toEqual(before);
	});
});

/** Both deletes read the row, then queue on its lock behind a third transaction. */
async function together(
	table: 'accessGroup' | 'accessRule',
	id: string,
	act: () => Promise<unknown>
) {
	const { db, schema } = await modules();
	const outcome = await db.transaction(async (tx) => {
		await tx.select().from(schema[table]).where(eq(schema[table].id, id)).for('update');
		const both = Promise.allSettled([act(), act()]);
		await new Promise((resolve) => setTimeout(resolve, 400));
		return { both };
	});
	return outcome.both;
}

const eventsOf = async (action: string, id: string) => {
	const { db, schema } = await modules();
	return db.$count(
		schema.auditEvent,
		and(eq(schema.auditEvent.subjectId, id), inArray(schema.auditEvent.action, [action]))
	);
};

it('a label save over a change made since the page loaded is refused as stale', async () => {
	const { actions } = await import('../../src/routes/(admin)/admin/labels/[id=uuid]/+page.server');
	const { id, key } = await newLabel();
	const loaded = { _loadedName: key, _loadedDescription: '' };
	const describe = (fields: Fields) => post(actions, 'save', { ...loaded, ...fields }, id);

	expect(await describe({ name: key, description: 'Zeile 1\nZeile 2' })).toEqual({ saved: true });
	expect(await describe({ name: 'Partner', description: '' })).toMatchObject({
		status: 409,
		data: { message: 'stale' }
	});
	expect(await row('label', id)).toMatchObject([{ name: key, description: 'Zeile 1\nZeile 2' }]);
	expect(await eventsOf('label.updated', id)).toBe(1);

	expect(await post(actions, 'save', { name: 'Partner', description: '' }, id)).toMatchObject({
		status: 409
	});

	const again = { _loadedName: key, _loadedDescription: 'Zeile 1\nZeile 2' };
	expect(
		await post(actions, 'save', { ...again, name: 'Partner', description: 'Neu' }, id)
	).toEqual({ saved: true });
});

it('a label save of the values it loaded writes neither the row nor an event', async () => {
	const { actions } = await import('../../src/routes/(admin)/admin/labels/[id=uuid]/+page.server');
	const { db } = await modules();
	const { id, key } = await newLabel();
	// `xmin` moves on every write, even of equal values.
	const version = async () =>
		(await db.execute<{ x: string }>(sql`SELECT xmin::text AS x FROM label WHERE id = ${id}`))[0]!
			.x;
	const before = await version();

	const loaded = { _loadedName: key, _loadedDescription: '' };
	expect(await post(actions, 'save', { ...loaded, name: key, description: '' }, id)).toEqual({
		saved: true
	});
	expect(
		await post(actions, 'save', { ...loaded, name: ` ${key} `, description: ' ' }, id)
	).toEqual({ saved: true });
	expect(await version()).toBe(before);
	expect(await eventsOf('label.updated', id)).toBe(0);

	expect(
		await post(actions, 'save', { ...loaded, name: `${key}-neu`, description: '' }, id)
	).toEqual({ saved: true });
	expect(await version()).not.toBe(before);
	expect(await eventsOf('label.updated', id)).toBe(1);

	const lines = { _loadedName: `${key}-neu`, _loadedDescription: 'Zeile 1\nZeile 2' };
	await post(
		actions,
		'save',
		{
			_loadedName: `${key}-neu`,
			_loadedDescription: '',
			name: `${key}-neu`,
			description: 'Zeile 1\nZeile 2'
		},
		id
	);
	const written = await version();
	expect(
		await post(
			actions,
			'save',
			{ ...lines, name: `${key}-neu`, description: 'Zeile 1\nZeile 2' },
			id
		)
	).toEqual({ saved: true });
	expect(await version()).toBe(written);
	expect(await eventsOf('label.updated', id)).toBe(2);
});

it('two deletes of one group at once are one deletion in the log', async () => {
	const { actions } = await import('../../src/routes/(admin)/admin/groups/[id=uuid]/+page.server');
	const id = await newGroup();
	const both = await together('accessGroup', id, () => post(actions, 'remove', {}, id));
	expect(both.map((one) => one.status)).toEqual(['fulfilled', 'fulfilled']);
	expect(await eventsOf('access_group.deleted', id)).toBe(1);
});

it('two deletes of one rule at once are one deletion in the log', async () => {
	const { actions } = await import('../../src/routes/(admin)/admin/rules/[id=uuid]/+page.server');
	const id = await newRule();
	const loaded = await loadedRule(id);
	await together('accessRule', id, () => post(actions, 'remove', loaded, id));
	expect(await eventsOf('access_rule.deleted', id)).toBe(1);
});
