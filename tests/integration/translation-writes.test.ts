import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { deleteApiClients } from '../helpers/api-client';
import { fakeRequestEvent } from '../helpers/request-event';
import { BY, seedStaff } from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'translation-writes-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const review = await import('../../src/lib/server/ops/review');
	const groups = await import('../../src/lib/server/access/groups');
	return { db: getDb(), schema, getOperation, runOperation, review, groups };
}

let staffId: string;
let grantId: string;
let clientId: string;
const created: { table: PgTable; id: string }[] = [];

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db);
	// Agreements need an admin.
	await db.update(schema.staffUser).set({ role: 'admin' }).where(eq(schema.staffUser.id, staffId));
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: schema.oauthClient.id });
	clientId = client!.id;
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: schema.oauthGrant.id });
	grantId = grant!.id;
});

afterEach(async () => {
	const { db, review } = await modules();
	await review.setReviewedTypes(db, []);
});

afterAll(async () => {
	const { db, schema } = await modules();
	// Newest first: an item goes before the category it was created in.
	for (const { table, id } of created.reverse()) {
		await db.delete(table).where(eq((table as typeof schema.control).id, id));
	}
	await db.delete(schema.setting).where(eq(schema.setting.key, 'agents.review'));
	await db.delete(schema.pendingAction).where(eq(schema.pendingAction.grantId, grantId));
	await db.delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, grantId));
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientId));
	await deleteApiClients(db, [principalId]);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const inConsole = () => ({ kind: 'staff' as const, staffId, via: { kind: 'console' as const } });
const agent = () => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'oauth' as const, grantId, clientHost: 'agent.example' }
});

let principalId: string;
let credentialId: string;
const principal = () => ({
	kind: 'service' as const,
	principalId,
	credentialId,
	tokenScopes: ['content:read' as const, 'content:write' as const]
});

beforeAll(async () => {
	const { db } = await modules();
	const store = await import('../../src/lib/server/service-principals/store');
	({ id: principalId } = await store.createPrincipal(db, {
		name: 'Emptied test',
		description: '',
		scopes: ['content:read', 'content:write'],
		labelIds: [],
		byStaffId: staffId
	}));
	const added = await store.addSecretCredential(db, {
		principalId,
		expiresAt: null,
		byStaffId: staffId
	});
	if (typeof added !== 'object' || added === null) throw new Error('no credential');
	credentialId = added.credentialId;
});

type Row = Record<string, unknown> & { id: string; updatedAt: string };
type Actor = ReturnType<typeof inConsole | typeof agent | typeof principal>;

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await modules();
	return (await runOperation(getOperation(name)!, actor, input, { locale: 'en' })) as Row;
}

const caught = (promise: Promise<unknown>) =>
	promise.then(
		() => expect.unreachable('expected a refusal'),
		(error: unknown) => error
	);

type Texts = Record<string, string>;

interface Kind {
	plural: string;
	write: 'set_translations' | 'update';
	table: string;
	required: Texts;
	optional?: string;
	extra?: () => Promise<Record<string, unknown>>;
}

const KINDS: Kind[] = [
	{
		plural: 'controls',
		write: 'set_translations',
		table: 'control',
		required: { title: 'MFA' },
		optional: 'description',
		extra: async () => ({ groupId: (await make('control_groups')).id })
	},
	{
		plural: 'answers',
		write: 'set_translations',
		table: 'answer',
		required: { question: 'Encrypted?', answer: 'Yes.' },
		extra: async () => ({ categoryId: (await make('answer_categories')).id, tier: 'public' })
	},
	{
		plural: 'documents',
		write: 'set_translations',
		table: 'document',
		required: { title: 'Policy' },
		optional: 'summary',
		extra: async () => ({ categoryId: (await make('document_categories')).id, tier: 'public' })
	},
	{
		plural: 'certifications',
		write: 'set_translations',
		table: 'certification',
		required: { scope: 'Everything' },
		extra: async () => ({ framework: 'ISO 27001', issuer: null })
	},
	{
		plural: 'subprocessors',
		write: 'set_translations',
		table: 'subprocessor',
		required: { purpose: 'Hosting', dataCategories: 'All' },
		extra: async () => ({ name: 'H', legalEntity: 'H GmbH', country: 'DE', region: 'EU' })
	},
	{
		plural: 'posture',
		write: 'set_translations',
		table: 'postureStatement',
		required: { label: 'MFA', statement: 'Everywhere' }
	},
	{
		plural: 'updates',
		write: 'set_translations',
		table: 'updatePost',
		required: { title: 'Notice', body: 'Text' },
		extra: async () => ({ kind: 'advisory' })
	},
	{
		plural: 'agreements',
		write: 'set_translations',
		table: 'ndaTemplate',
		required: { name: 'NDA' },
		optional: 'description'
	},
	{
		plural: 'control_groups',
		write: 'update',
		table: 'controlGroup',
		required: { name: 'Access' },
		optional: 'description'
	},
	{
		plural: 'answer_categories',
		write: 'update',
		table: 'answerCategory',
		required: { name: 'General' }
	},
	{
		plural: 'document_categories',
		write: 'update',
		table: 'documentCategory',
		required: { name: 'Policies' }
	}
];

async function make(plural: string, locales: readonly string[] = ['de', 'en']): Promise<Row> {
	const { schema } = await modules();
	const kind = KINDS.find((entry) => entry.plural === plural)!;
	const extra = await kind.extra?.();
	const row = await run(`${plural}.create`, inConsole(), {
		slug: `emptied-${randomUUID().slice(0, 8)}`,
		...extra,
		translations: Object.fromEntries(locales.map((locale) => [locale, kind.required]))
	});
	created.push({ table: schema[kind.table as 'control'], id: row.id });
	return row;
}

async function refusal(kind: Kind, item: Row, actor: Actor, translations: Record<string, Texts>) {
	const { db, schema } = await modules();
	const table = schema[kind.table as 'control'];
	const stateOf = async () => ({
		version: await db
			.select({ updatedAt: table.updatedAt })
			.from(table)
			.where(eq(table.id, item.id)),
		events: await db.$count(schema.auditEvent, eq(schema.auditEvent.subjectId, item.id))
	});
	const before = await stateOf();
	const error = await caught(
		run(`${kind.plural}.${kind.write}`, actor, {
			id: item.id,
			expectedUpdatedAt: item.updatedAt,
			translations
		})
	);
	expect(await stateOf()).toEqual(before);
	return error;
}

const blank = (texts: Texts): Texts =>
	Object.fromEntries(Object.keys(texts).map((field) => [field, ' ']));

describe.each(KINDS)('$plural $write', (kind) => {
	const [first] = Object.keys(kind.required);

	it.each([
		['an agent', agent],
		['the console', inConsole]
	])('refuses %s emptying a stored translation, and writes nothing', async (_who, actor) => {
		const item = await make(kind.plural);
		expect(
			await refusal(kind, item, actor(), {
				de: kind.required,
				en: { ...blank(kind.required), ...(kind.optional && { [kind.optional]: 'Still here' }) }
			})
		).toMatchObject({ code: 'invalid', field: first, locale: 'en', reason: 'not_removable' });
	});

	it.runIf(kind.optional)('refuses an optional text alone, on the first required', async () => {
		const item = await make(kind.plural, ['de']);
		const error = await refusal(kind, item, agent(), {
			de: kind.required,
			en: { [first!]: '', [kind.optional!]: 'Text' }
		});
		expect(error).toMatchObject({ code: 'invalid', field: first, locale: 'en' });
		expect(error).not.toMatchObject({ reason: 'not_removable' });
	});

	it.each([
		['the console', inConsole, false],
		['an agent', agent, false],
		['an agent under review', agent, true],
		['an API client', principal, false],
		['an API client under review', principal, true]
	])('answers %s with an old version as stale, not as emptied', async (_who, actor, reviewed) => {
		const { db, review } = await modules();
		const old = await make(kind.plural, ['de']);
		const added = await run(`${kind.plural}.${kind.write}`, inConsole(), {
			id: old.id,
			expectedUpdatedAt: old.updatedAt,
			translations: { de: kind.required, en: kind.required }
		});
		expect(added.updatedAt).not.toBe(old.updatedAt);
		if (reviewed) await review.setReviewedTypes(db, review.REVIEW_TYPES);

		expect(
			await refusal(kind, old, actor(), { de: kind.required, en: blank(kind.required) })
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt', reason: 'stale' });
	});

	it('takes a locale never filled and still empty, and one left out', async () => {
		const germanOnly = await make(kind.plural, ['de']);
		await run(`${kind.plural}.${kind.write}`, agent(), {
			id: germanOnly.id,
			expectedUpdatedAt: germanOnly.updatedAt,
			translations: { de: kind.required, en: blank(kind.required) }
		});
		const both = await make(kind.plural);
		await run(`${kind.plural}.${kind.write}`, agent(), {
			id: both.id,
			expectedUpdatedAt: both.updatedAt,
			translations: { de: kind.required }
		});
	});
});

it('under review it is refused at once, never put to the person', async () => {
	const { db, schema, review } = await modules();
	const item = await make('controls');
	const published = await run('controls.update', inConsole(), {
		id: item.id,
		expectedUpdatedAt: item.updatedAt,
		slug: item.slug,
		groupId: item.groupId,
		status: item.status,
		evidence: [],
		ownerStaffId: null,
		reviewIntervalDays: null,
		published: true
	});
	await review.setReviewedTypes(db, ['controls']);

	const kind = KINDS.find((entry) => entry.plural === 'controls')!;
	expect(await refusal(kind, published, agent(), { en: { title: '' } })).toMatchObject({
		code: 'invalid',
		reason: 'not_removable'
	});
	// `item` still carries the version from before the publish.
	expect(await refusal(kind, item, agent(), { en: { title: '' } })).toMatchObject({
		code: 'conflict',
		reason: 'stale'
	});
	expect(await db.$count(schema.pendingAction, eq(schema.pendingAction.grantId, grantId))).toBe(0);
});

async function save(actions: unknown, id: string, version: string, fields: Texts) {
	const form = new FormData();
	form.set('expectedUpdatedAt', version);
	for (const [name, value] of Object.entries(fields)) {
		form.set(name, value);
		form.append('_changed', name);
	}
	const event = fakeRequestEvent({
		params: { id },
		locals: { staff: { id: staffId }, locale: 'de' } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions as { save: (event: unknown) => Promise<unknown> }).save({ ...event, request });
}

it("the control editor's save names the field, its language and the reason", async () => {
	const { actions } =
		await import('../../src/routes/(admin)/admin/controls/[id=uuid]/+page.server');
	const item = await make('controls');
	expect(
		await save(actions, item.id, item.updatedAt, {
			'title.de': 'Neu',
			'title.en': '',
			'description.en': ''
		})
	).toMatchObject({
		status: 400,
		data: { field: 'title', locale: 'en', message: 'not-removable' }
	});
	expect((await run('controls.get', inConsole(), { id: item.id })).titles).toEqual({
		de: 'MFA',
		en: 'MFA'
	});
});

it("a document group's save, which is no operation, refuses it the same way", async () => {
	const { db, schema, groups } = await modules();
	const { actions } = await import('../../src/routes/(admin)/admin/groups/[id=uuid]/+page.server');
	const id = await groups.createGroup(db, { slug: `emptied-${randomUUID()}` }, BY);
	created.push({ table: schema.accessGroup, id });
	await groups.setGroupTranslation(db, id, 'de', { name: 'Kunden', description: null });
	await groups.setGroupTranslation(db, id, 'en', { name: 'Customers', description: null });
	const version = (await groups.getGroup(db, id))!.updatedAt.toISOString();

	expect(
		await save(actions, id, version, { 'name.de': 'Neu', 'name.en': '', 'description.en': '' })
	).toMatchObject({
		status: 400,
		data: { field: 'name', locale: 'en', message: 'not-removable' }
	});
	const after = (await groups.getGroup(db, id))!;
	expect(after.names).toEqual({ de: 'Kunden', en: 'Customers' });
	expect(after.updatedAt.toISOString()).toBe(version);
	expect(
		await db.$count(
			schema.auditEvent,
			and(
				eq(schema.auditEvent.subjectId, id),
				inArray(schema.auditEvent.action, ['access_group.translation.updated'])
			)
		)
	).toBe(0);
});

async function publish(kind: Kind, item: Row): Promise<Row> {
	const { db, schema } = await modules();
	if (kind.plural === 'agreements') {
		const [version] = await db
			.insert(schema.ndaTemplateVersion)
			.values({ templateId: item.id, version: 1, effectiveFrom: new Date() })
			.returning({ id: schema.ndaTemplateVersion.id });
		created.push({ table: schema.ndaTemplateVersion, id: version!.id });
		return item;
	}
	const live: Record<string, object> = {
		documents: { status: 'published' },
		updates: { publishedAt: new Date() }
	};
	const table = schema[kind.table as 'control'];
	await db
		.update(table)
		.set(live[kind.plural] ?? { published: true })
		.where(eq(table.id, item.id));
	return item;
}

async function written(kind: Kind, id: string) {
	const { db, schema } = await modules();
	const table = schema[kind.table as 'control'];
	const [row] = await db.select().from(table).where(eq(table.id, id));
	return { row, events: await db.$count(schema.auditEvent, eq(schema.auditEvent.subjectId, id)) };
}

describe.each(KINDS)('$plural $write with texts already stored', (kind) => {
	const write = (item: Row, actor: Actor, translations: Record<string, Texts>) =>
		run(`${kind.plural}.${kind.write}`, actor, {
			id: item.id,
			expectedUpdatedAt: item.updatedAt,
			translations
		});
	const stored = { de: kind.required, en: kind.required };

	it.each([
		['the console', inConsole],
		['an agent', agent],
		['an API client', principal]
	])('sent again by %s, moves no date and records nothing', async (_who, actor) => {
		const item = await make(kind.plural);
		const before = await written(kind, item.id);
		expect(await write(item, actor(), stored)).toMatchObject({ updatedAt: item.updatedAt });
		expect(await written(kind, item.id)).toEqual(before);
	});

	it.runIf(kind.write === 'set_translations')(
		'under review, only a text that differs waits, is named and is recorded',
		async () => {
			const { db, schema, review } = await modules();
			const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
			const item = await publish(kind, await make(kind.plural));
			await review.setReviewedTypes(db, review.REVIEW_TYPES);
			const before = await written(kind, item.id);

			await write(item, agent(), stored);
			expect(await written(kind, item.id)).toEqual(before);

			const [first] = Object.keys(kind.required);
			const refused = (await caught(
				write(item, agent(), {
					de: kind.required,
					en: { ...kind.required, [first!]: 'Something else' }
				})
			)) as { code: string; pendingActionId: string };
			expect(refused.code).toBe('confirmation_required');
			const [pending] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refused.pendingActionId));
			expect(pending!.description).toMatch(/\ben\b/);
			expect(pending!.description).not.toMatch(/\bde\b/);

			await confirmPendingAction(db, { id: refused.pendingActionId, staffId, via: 'console' });
			const events = await db
				.select({ meta: schema.auditEvent.meta })
				.from(schema.auditEvent)
				.where(
					and(eq(schema.auditEvent.subjectId, item.id), eq(schema.auditEvent.actorGrantId, grantId))
				);
			expect(events).toEqual([{ meta: expect.objectContaining({ locales: ['en'] }) }]);
		}
	);
});

it('a text stored with CRLF and posted back with LF is the same text', async () => {
	const kind = KINDS.find((entry) => entry.plural === 'updates')!;
	const { schema } = await modules();
	const item = await run('updates.create', agent(), {
		slug: `emptied-${randomUUID().slice(0, 8)}`,
		kind: 'advisory',
		translations: { de: { title: 'Hinweis', body: 'Eins\r\nZwei' } }
	});
	created.push({ table: schema.updatePost, id: item.id });
	const before = await written(kind, item.id);
	await run('updates.set_translations', inConsole(), {
		id: item.id,
		expectedUpdatedAt: item.updatedAt,
		translations: { de: { title: 'Hinweis', body: 'Eins\nZwei' } }
	});
	expect(await written(kind, item.id)).toEqual(before);
});

it('an agreement text sent again moves no date and records nothing', async () => {
	const { db, schema } = await modules();
	const template = await make('agreements');
	const { versionId } = (await run('agreements.create_version', inConsole(), {
		templateId: template.id
	})) as unknown as { versionId: string };
	created.push({ table: schema.ndaTemplateVersion, id: versionId });
	const stateOf = async () => {
		const [row] = await db
			.select()
			.from(schema.ndaTemplateVersion)
			.where(eq(schema.ndaTemplateVersion.id, versionId));
		const events = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.subjectId, versionId),
					eq(schema.auditEvent.action, 'nda_template_version.updated')
				)
			);
		return { row: row!, events };
	};
	const setBody = async (bodies: Texts) =>
		run('agreements.set_body', inConsole(), {
			versionId,
			expectedUpdatedAt: (await stateOf()).row.updatedAt.toISOString(),
			bodies
		});
	await setBody({ de: '# NDA\n\nGeheim.', en: '# NDA\n\nSecret.' });
	const before = await stateOf();

	await setBody({ de: '# NDA\n\nGeheim.', en: '# NDA\r\n\r\nSecret.' });
	expect(await stateOf()).toEqual(before);

	await setBody({ de: '# NDA\n\nGeheim.', en: '# NDA\n\nVery secret.' });
	expect((await stateOf()).events.slice(before.events.length)).toEqual([
		{ meta: { locales: ['en'] } }
	]);
});

describe.each(KINDS.filter((kind) => kind.optional))('$plural $write field by field', (kind) => {
	const optional = kind.optional!;
	const written = async (id: string) =>
		JSON.stringify(
			kind.write === 'update'
				? ((await run(`${kind.plural}.list`, inConsole(), {})) as unknown as Row[]).find(
						(row) => row.id === id
					)
				: await run(`${kind.plural}.get`, inConsole(), { id })
		);
	const write = (item: Row, texts: Texts) =>
		run(`${kind.plural}.${kind.write}`, agent(), {
			id: item.id,
			expectedUpdatedAt: item.updatedAt,
			translations: { de: texts }
		});

	it('leaves an optional text it does not send, and removes one sent empty', async () => {
		const item = await make(kind.plural);
		const filled = await write(item, { ...kind.required, [optional]: 'Optional text' });
		const [first] = Object.keys(kind.required);
		const renamed = await write(filled, { ...kind.required, [first!]: 'Renamed' });
		expect(await written(item.id)).toContain('Renamed');
		expect(await written(item.id)).toContain('Optional text');

		await write(renamed, { ...kind.required, [first!]: 'Renamed', [optional]: '' });
		expect(await written(item.id)).toContain('Renamed');
		expect(await written(item.id)).not.toContain('Optional text');
	});

	it('is cleared by the console’s editor, which posts it empty', async () => {
		const editors: Record<string, () => Promise<{ actions: object }>> = {
			controls: () => import('../../src/routes/(admin)/admin/controls/[id=uuid]/+page.server'),
			documents: () => import('../../src/routes/(admin)/admin/documents/[id=uuid]/+page.server'),
			agreements: () => import('../../src/routes/(admin)/admin/agreements/[id=uuid]/+page.server'),
			control_groups: () =>
				import('../../src/routes/(admin)/admin/controls/groups/[id=uuid]/+page.server')
		};
		const item = await make(kind.plural);
		const filled = await write(item, { ...kind.required, [optional]: 'Optional text' });
		const { actions } = (await editors[kind.plural]!()) as {
			actions: { save: (event: unknown) => Promise<unknown> };
		};
		const form = new FormData();
		form.set('expectedUpdatedAt', filled.updatedAt);
		form.append('_changed', `${optional}.de`);
		for (const [field, text] of Object.entries(kind.required)) form.set(`${field}.de`, text);
		form.set(`${optional}.de`, '');
		const event = fakeRequestEvent({
			params: { id: item.id },
			locals: { staff: { id: staffId }, locale: 'de' } as never
		});
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		await actions.save({ ...event, request });
		expect(await written(item.id)).not.toContain('Optional text');
	});

	it('refuses a field the type does not have', async () => {
		const item = await make(kind.plural);
		expect(
			await refusal(kind, item, agent(), { de: { ...kind.required, unheardOf: 'Text' } })
		).toMatchObject({ code: 'invalid', field: 'unheardOf', locale: 'de' });
	});
});
