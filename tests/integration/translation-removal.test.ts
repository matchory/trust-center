import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApiClients } from '../helpers/api-client';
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'translation-removal-'))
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
	const pending = await import('../../src/lib/server/ops/pending');
	return { db: getDb(), schema, getOperation, runOperation, review, groups, pending };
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

afterAll(async () => {
	const { db, schema } = await modules();
	// Newest first: an item goes before the category it was created in.
	for (const { table, id } of created.reverse()) {
		await db.delete(table).where(eq((table as typeof schema.control).id, id));
	}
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
const principal = (...extra: 'content:publish'[]) => ({
	kind: 'service' as const,
	principalId,
	credentialId,
	tokenScopes: ['content:read' as const, 'content:write' as const, ...extra]
});

beforeAll(async () => {
	const { db } = await modules();
	const store = await import('../../src/lib/server/service-principals/store');
	({ id: principalId } = await store.createPrincipal(db, {
		name: 'Removal test',
		description: '',
		scopes: ['content:read', 'content:write', 'content:publish'],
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
type Modules = Awaited<ReturnType<typeof modules>>;

interface Kind {
	plural: string;
	table: string;
	texts: string;
	owner: string;
	action: string;
	required: Texts;
	extra?: () => Promise<Record<string, unknown>>;
	/** Makes the row one a visitor reads. */
	publish: (mods: Modules, id: string) => Promise<unknown>;
}

const flag =
	(table: string, values: Record<string, unknown>) =>
	({ db, schema }: Modules, id: string) =>
		db
			.update(schema[table as 'control'])
			.set(values)
			.where(eq(schema[table as 'control'].id, id));

async function publishedControlIn({ db, schema }: Modules, groupId: string) {
	const [row] = await db
		.insert(schema.control)
		.values({ slug: `removal-${randomUUID().slice(0, 8)}`, groupId, published: true })
		.returning({ id: schema.control.id });
	created.push({ table: schema.control, id: row!.id });
}

const heldBy =
	(table: 'answer' | 'document', values: Record<string, unknown>) =>
	async ({ db, schema }: Modules, categoryId: string) => {
		const [row] = await db
			.insert(schema[table] as typeof schema.answer)
			.values({ slug: `removal-${randomUUID().slice(0, 8)}`, categoryId, ...values } as never)
			.returning({ id: schema[table].id });
		created.push({ table: schema[table], id: row!.id });
	};

async function publishedVersionOf({ db, schema }: Modules, templateId: string) {
	const [row] = await db
		.insert(schema.ndaTemplateVersion)
		.values({ templateId, version: 1, effectiveFrom: new Date() })
		.returning({ id: schema.ndaTemplateVersion.id });
	created.push({ table: schema.ndaTemplateVersion, id: row!.id });
}

const KINDS: Kind[] = [
	{
		plural: 'controls',
		table: 'control',
		texts: 'controlTranslation',
		owner: 'controlId',
		action: 'control',
		required: { title: 'MFA' },
		extra: async () => ({ groupId: (await make('control_groups')).id }),
		publish: flag('control', { published: true })
	},
	{
		plural: 'answers',
		table: 'answer',
		texts: 'answerTranslation',
		owner: 'answerId',
		action: 'answer',
		required: { question: 'Encrypted?', answer: 'Yes.' },
		extra: async () => ({ categoryId: (await make('answer_categories')).id, tier: 'public' }),
		publish: flag('answer', { published: true })
	},
	{
		plural: 'documents',
		table: 'document',
		texts: 'documentTranslation',
		owner: 'documentId',
		action: 'document',
		required: { title: 'Policy' },
		extra: async () => ({ categoryId: (await make('document_categories')).id, tier: 'public' }),
		publish: flag('document', { status: 'published' })
	},
	{
		plural: 'certifications',
		table: 'certification',
		texts: 'certificationTranslation',
		owner: 'certificationId',
		action: 'certification',
		required: { scope: 'Everything' },
		extra: async () => ({ framework: 'ISO 27001', issuer: null }),
		publish: flag('certification', { published: true })
	},
	{
		plural: 'subprocessors',
		table: 'subprocessor',
		texts: 'subprocessorTranslation',
		owner: 'subprocessorId',
		action: 'subprocessor',
		required: { purpose: 'Hosting', dataCategories: 'All' },
		extra: async () => ({ name: 'H', legalEntity: 'H GmbH', country: 'DE', region: 'EU' }),
		publish: flag('subprocessor', { published: true })
	},
	{
		plural: 'posture',
		table: 'postureStatement',
		texts: 'postureStatementTranslation',
		owner: 'statementId',
		action: 'posture',
		required: { label: 'MFA', statement: 'Everywhere' },
		publish: flag('postureStatement', { published: true })
	},
	{
		plural: 'updates',
		table: 'updatePost',
		texts: 'updatePostTranslation',
		owner: 'postId',
		action: 'update',
		required: { title: 'Notice', body: 'Text' },
		extra: async () => ({ kind: 'advisory' }),
		publish: flag('updatePost', { publishedAt: new Date() })
	},
	{
		plural: 'agreements',
		table: 'ndaTemplate',
		texts: 'ndaTemplateTranslation',
		owner: 'templateId',
		action: 'nda_template',
		required: { name: 'NDA' },
		publish: publishedVersionOf
	},
	{
		plural: 'control_groups',
		table: 'controlGroup',
		texts: 'controlGroupTranslation',
		owner: 'groupId',
		action: 'control_group',
		required: { name: 'Access' },
		publish: publishedControlIn
	},
	{
		plural: 'answer_categories',
		table: 'answerCategory',
		texts: 'answerCategoryTranslation',
		owner: 'categoryId',
		action: 'answer_category',
		required: { name: 'General' },
		publish: heldBy('answer', { tier: 'public', published: true })
	},
	{
		plural: 'document_categories',
		table: 'documentCategory',
		texts: 'documentCategoryTranslation',
		owner: 'categoryId',
		action: 'document_category',
		required: { name: 'Policies' },
		publish: heldBy('document', { tier: 'public', status: 'published' })
	}
];

const writeOf = (kind: Kind) => (kind.plural.includes('_') ? 'update' : 'set_translations');

const kindOf = (plural: string) => KINDS.find((entry) => entry.plural === plural)!;

async function make(plural: string, locales: readonly string[] = ['de', 'en']): Promise<Row> {
	const { schema } = await modules();
	const kind = kindOf(plural);
	const extra = await kind.extra?.();
	const row = await run(`${plural}.create`, inConsole(), {
		slug: `removal-${randomUUID().slice(0, 8)}`,
		...extra,
		translations: Object.fromEntries(locales.map((locale) => [locale, kind.required]))
	});
	created.push({ table: schema[kind.table as 'control'], id: row.id });
	return row;
}

async function stateOf(kind: Kind, id: string) {
	const { db, schema } = await modules();
	const table = schema[kind.table as 'control'];
	const texts = schema[kind.texts as 'controlTranslation'] as unknown as PgTable & {
		locale: PgColumn;
	} & Record<string, PgColumn>;
	const [row] = await db.select({ updatedAt: table.updatedAt }).from(table).where(eq(table.id, id));
	const locales = await db
		.select({ locale: texts.locale })
		.from(texts)
		.where(eq(texts[kind.owner]!, id));
	const events = await db
		.select({ meta: schema.auditEvent.meta })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.subjectId, id),
				eq(schema.auditEvent.action, `${kind.action}.translation_removed`)
			)
		);
	return {
		version: row!.updatedAt.toISOString(),
		locales: locales.map((entry) => entry.locale as string).sort(),
		events: events.map((event) => event.meta)
	};
}

const remove = (kind: Kind, actor: Actor, id: string, version: string, locale: string) =>
	run(`${kind.plural}.delete_translation`, actor, { id, expectedUpdatedAt: version, locale });

describe.each(KINDS)('$plural delete_translation', (kind) => {
	it('removes one locale, moves the version and records it once', async () => {
		const item = await make(kind.plural);
		const result = await remove(kind, inConsole(), item.id, item.updatedAt, 'en');

		const after = await stateOf(kind, item.id);
		expect(after.locales).toEqual(['de']);
		expect(after.version).not.toBe(item.updatedAt);
		expect(result.updatedAt).toBe(after.version);
		expect(after.events).toEqual([expect.objectContaining({ locales: ['en'] })]);
	});

	it('answers an old version as stale and a locale with nothing stored as not found', async () => {
		const item = await make(kind.plural, ['de']);
		const before = await stateOf(kind, item.id);

		expect(
			await caught(remove(kind, agent(), item.id, new Date(0).toISOString(), 'de'))
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt', reason: 'stale' });
		expect(await caught(remove(kind, agent(), item.id, item.updatedAt, 'en'))).toMatchObject({
			code: 'not_found'
		});
		expect(await caught(remove(kind, inConsole(), item.id, item.updatedAt, 'en'))).toMatchObject({
			code: 'not_found'
		});
		expect(await stateOf(kind, item.id)).toEqual(before);
	});

	it('lets an agent and an API client remove one from a row no visitor reads', async () => {
		const item = await make(kind.plural);
		const first = await remove(kind, agent(), item.id, item.updatedAt, 'en');
		const again = await run(
			`${kind.plural}.${kind.plural.includes('_') ? 'update' : 'set_translations'}`,
			inConsole(),
			{
				id: item.id,
				expectedUpdatedAt: first.updatedAt,
				translations: { de: kind.required, en: kind.required }
			}
		);
		await remove(kind, principal(), item.id, again.updatedAt, 'en');
		expect((await stateOf(kind, item.id)).locales).toEqual(['de']);
	});

	it('on a published row waits for the person, then removes it', async () => {
		const mods = await modules();
		const item = await make(kind.plural);
		await kind.publish(mods, item.id);
		const { version } = await stateOf(kind, item.id);

		expect(await caught(remove(kind, principal(), item.id, version, 'en'))).toMatchObject({
			code: 'forbidden',
			scope: 'content:publish'
		});
		const waiting = (await caught(remove(kind, agent(), item.id, version, 'en'))) as {
			code: string;
			pendingActionId: string;
		};
		expect(waiting.code).toBe('confirmation_required');
		expect((await stateOf(kind, item.id)).locales).toEqual(['de', 'en']);
		const [stored] = await mods.db
			.select({ description: mods.schema.pendingAction.description })
			.from(mods.schema.pendingAction)
			.where(eq(mods.schema.pendingAction.id, waiting.pendingActionId));
		expect(stored!.description).toMatch(/^Remove the English text of the /);

		expect(
			await mods.pending.confirmPendingAction(mods.db, {
				id: waiting.pendingActionId,
				staffId,
				via: 'console'
			})
		).toMatchObject({ outcome: 'confirmed' });
		const after = await stateOf(kind, item.id);
		expect(after.locales).toEqual(['de']);
		expect(after.events).toEqual([
			expect.objectContaining({ locales: ['en'], pendingActionId: waiting.pendingActionId })
		]);

		const again = await run(`${kind.plural}.${writeOf(kind)}`, inConsole(), {
			id: item.id,
			expectedUpdatedAt: after.version,
			translations: { de: kind.required, en: kind.required }
		});
		await remove(kind, principal('content:publish'), item.id, again.updatedAt, 'en');
		expect((await stateOf(kind, item.id)).locales).toEqual(['de']);
	});
});

it.each(['document_categories', 'answer_categories'])(
	'%s keep their name in the default locale',
	async (plural) => {
		const kind = kindOf(plural);
		const item = await make(plural);
		for (const actor of [inConsole(), agent()]) {
			expect(await caught(remove(kind, actor, item.id, item.updatedAt, 'de'))).toMatchObject({
				code: 'precondition',
				field: 'locale'
			});
		}
		expect((await stateOf(kind, item.id)).locales).toEqual(['de', 'en']);
	}
);

it('a control group keeps its default-locale name while it holds a published control', async () => {
	const mods = await modules();
	const kind = kindOf('control_groups');
	const empty = await make('control_groups');
	await remove(kind, inConsole(), empty.id, empty.updatedAt, 'de');
	expect((await stateOf(kind, empty.id)).locales).toEqual(['en']);

	const item = await make('control_groups');
	await kind.publish(mods, item.id);
	const { version } = await stateOf(kind, item.id);
	for (const actor of [inConsole(), agent(), principal('content:publish')]) {
		expect(await caught(remove(kind, actor, item.id, version, 'de'))).toMatchObject({
			code: 'precondition',
			field: 'locale'
		});
	}
	expect((await stateOf(kind, item.id)).locales).toEqual(['de', 'en']);
});

it('a control group shown only under another locale’s name keeps that name', async () => {
	const mods = await modules();
	const { listPublicControlGroups } = await import('../../src/lib/server/content/controls');
	const kind = kindOf('control_groups');
	const item = await make('control_groups', ['en']);
	await kind.publish(mods, item.id);
	const [held] = await mods.db
		.select({ id: mods.schema.control.id })
		.from(mods.schema.control)
		.where(eq(mods.schema.control.groupId, item.id));
	await mods.db
		.insert(mods.schema.controlTranslation)
		.values({ controlId: held!.id, locale: 'en', title: 'MFA' });
	const listed = async () =>
		(await listPublicControlGroups(mods.db, { locale: 'en', defaultLocale: 'de' })).some(
			(group) => group.id === item.id
		);
	expect(await listed()).toBe(true);

	const { version } = await stateOf(kind, item.id);
	for (const actor of [inConsole(), agent(), principal('content:publish')]) {
		expect(await caught(remove(kind, actor, item.id, version, 'en'))).toMatchObject({
			code: 'precondition',
			field: 'locale',
			locale: 'en'
		});
	}
	expect(await listed()).toBe(true);
	expect(await caught(remove(kind, inConsole(), item.id, version, 'de'))).toMatchObject({
		code: 'not_found'
	});

	const named = await run('control_groups.update', inConsole(), {
		id: item.id,
		expectedUpdatedAt: version,
		translations: { de: kind.required }
	});
	await remove(kind, inConsole(), item.id, named.updatedAt, 'en');
	expect((await stateOf(kind, item.id)).locales).toEqual(['de']);
});

it.each(['document_categories', 'answer_categories'])(
	'%s named before the default locale changed keep the name they have',
	async (plural) => {
		const { db, schema } = await modules();
		const kind = kindOf(plural);
		const item = await make(plural);
		const texts = schema[kind.texts as 'documentCategoryTranslation'];
		await db.delete(texts).where(and(eq(texts.categoryId, item.id), eq(texts.locale, 'de')));
		expect(await caught(remove(kind, inConsole(), item.id, item.updatedAt, 'en'))).toMatchObject({
			code: 'precondition',
			field: 'locale',
			locale: 'en'
		});
		expect((await stateOf(kind, item.id)).locales).toEqual(['en']);
	}
);

it('removing an answer’s text undoes its review, as changing it does', async () => {
	const { db, schema } = await modules();
	const item = await make('answers');
	const dates = async () =>
		(
			await db
				.select({ text: schema.answer.textChangedAt, content: schema.answer.contentChangedAt })
				.from(schema.answer)
				.where(eq(schema.answer.id, item.id))
		)[0]!;
	const before = await dates();
	await remove(kindOf('answers'), inConsole(), item.id, item.updatedAt, 'en');
	const after = await dates();
	expect(after.text!.getTime()).toBeGreaterThan(before.text!.getTime());
	expect(after.content!.getTime()).toBeGreaterThan(before.content!.getTime());
});

describe('agreements.delete_body', () => {
	async function draft() {
		const template = await make('agreements');
		const version = await run('agreements.create_version', inConsole(), {
			templateId: template.id
		});
		const versionId = (version as unknown as { versionId: string }).versionId;
		created.push({ table: (await modules()).schema.ndaTemplateVersion, id: versionId });
		const [row] = (
			(await run('agreements.get', inConsole(), { id: template.id })) as unknown as {
				versions: Row[];
			}
		).versions;
		const written = await run('agreements.set_body', inConsole(), {
			versionId,
			expectedUpdatedAt: row!.updatedAt,
			bodies: { de: 'Text', en: 'Text' }
		});
		return { versionId, updatedAt: written.updatedAt };
	}

	const removeBody = (actor: Actor, versionId: string, version: string, locale: string) =>
		run('agreements.delete_body', actor, { versionId, expectedUpdatedAt: version, locale });

	it('removes a draft’s text in one locale, for an agent too', async () => {
		const { db, schema } = await modules();
		const { versionId, updatedAt } = await draft();
		const result = (await removeBody(agent(), versionId, updatedAt, 'en')) as unknown as {
			locales: string[];
			updatedAt: string;
		};
		expect(result.locales).toEqual(['de']);
		expect(result.updatedAt).not.toBe(updatedAt);
		expect(
			await db.$count(
				schema.auditEvent,
				and(
					eq(schema.auditEvent.subjectId, versionId),
					eq(schema.auditEvent.action, 'nda_template_version.translation_removed')
				)
			)
		).toBe(1);
		expect(await caught(removeBody(agent(), versionId, result.updatedAt, 'en'))).toMatchObject({
			code: 'not_found'
		});
		expect(await caught(removeBody(agent(), versionId, updatedAt, 'de'))).toMatchObject({
			code: 'conflict',
			reason: 'stale'
		});
	});

	it('refuses a published version’s text', async () => {
		const { versionId, updatedAt } = await draft();
		const published = await run('agreements.publish_version', inConsole(), {
			versionId,
			expectedUpdatedAt: updatedAt
		});
		expect(
			await caught(removeBody(inConsole(), versionId, published.updatedAt, 'en'))
		).toMatchObject({ code: 'precondition', field: 'body', detail: 'published' });
	});
});

describe('a document group, which is no operation', () => {
	it('removes one locale, and answers a stale version and a missing text', async () => {
		const { db, schema, groups } = await modules();
		const id = await groups.createGroup(db, { slug: `removal-${randomUUID()}` }, BY);
		created.push({ table: schema.accessGroup, id });
		await groups.setGroupTranslation(db, id, 'de', { name: 'Kunden', description: null });
		await groups.setGroupTranslation(db, id, 'en', { name: 'Customers', description: null });
		const version = (await groups.getGroup(db, id))!.updatedAt.toISOString();
		const by = { staffId, ip: undefined, ua: undefined };

		expect(
			await groups.removeGroupTranslation(
				db,
				id,
				{ expectedUpdatedAt: new Date(0).toISOString(), locale: 'en' },
				by
			)
		).toBe('stale');
		expect(
			await groups.removeGroupTranslation(db, id, { expectedUpdatedAt: version, locale: 'en' }, by)
		).toBe('ok');
		const after = (await groups.getGroup(db, id))!;
		expect(after.names).toEqual({ de: 'Kunden' });
		expect(
			await groups.removeGroupTranslation(
				db,
				id,
				{ expectedUpdatedAt: after.updatedAt.toISOString(), locale: 'en' },
				by
			)
		).toBe('missing');
		const events = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.subjectId, id),
					eq(schema.auditEvent.action, 'access_group.translation_removed')
				)
			);
		expect(events).toEqual([{ meta: { name: 'Kunden', locales: ['en'] } }]);
	});
});
