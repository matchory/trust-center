import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/lib/server/db';
import { deleteApiClients } from '../helpers/api-client';
import { caught, inConsole, opsModules, trackPeople, NO_TEXT, type Actor } from '../helpers/ops';

const people = trackPeople();
const principals: string[] = [];
const created: { table: PgTable; id: string }[] = [];

let staffId: string;
let agent: Actor;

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-first-text-'))
	});
	staffId = await people.person();
	agent = await people.agentOf(staffId);
});

afterAll(async () => {
	const { db, schema } = await opsModules();
	// Items before the categories and groups, which refuse to go while they hold one.
	const holders: PgTable[] = [
		schema.controlGroup,
		schema.documentCategory,
		schema.answerCategory,
		schema.ndaTemplate
	];
	const holds = ({ table }: { table: PgTable }) => Number(holders.includes(table));
	for (const { table, id } of created.sort((a, b) => holds(a) - holds(b))) {
		await db.delete(table).where(eq((table as PgTable & { id: PgColumn }).id, id));
	}
	if (principals.length > 0) await deleteApiClients(db, principals);
	await people.release();
});

type Row = Record<string, unknown> & { id: string; slug: string; updatedAt: string };
type Texts = Record<string, string>;
type Locales = { locale: string; defaultLocale: string };

async function run(name: string, actor: unknown, input: unknown) {
	const { getOperation, runOperation } = await opsModules();
	return (await runOperation(getOperation(name)!, actor as never, input, {
		locale: 'en'
	})) as Row;
}

interface Kind {
	plural: string;
	table: string;
	texts: Texts;
	live: object;
	item: string;
	extra?: () => Promise<Record<string, unknown>>;
	listed: (db: Db, opts: Locales) => Promise<{ id: string }[]>;
}

const NAMES = { de: { name: 'Zugang' }, en: { name: 'Access' } };

const KINDS: Kind[] = [
	{
		plural: 'controls',
		table: 'control',
		texts: { title: 'MFA' },
		live: { published: true },
		item: 'published control',
		extra: async () => ({
			groupId: (await create('control_groups', 'controlGroup', NAMES)).id,
			status: 'implemented'
		}),
		listed: async (db, opts) => {
			const { listPublicControlGroups } = await import('../../src/lib/server/content/controls');
			return (await listPublicControlGroups(db, opts)).flatMap((group) => group.controls);
		}
	},
	{
		plural: 'answers',
		table: 'answer',
		texts: { question: 'Encrypted?', answer: 'Yes.' },
		live: { published: true },
		item: 'published FAQ answer',
		extra: async () => ({
			categoryId: (await create('answer_categories', 'answerCategory', NAMES)).id,
			tier: 'public'
		}),
		listed: async (db, opts) => {
			const { listPublicAnswers } = await import('../../src/lib/server/content/answers');
			return (await listPublicAnswers(db, opts)).flatMap((group) =>
				group.answers.map((row) => ({ id: row.id! }))
			);
		}
	},
	{
		plural: 'documents',
		table: 'document',
		texts: { title: 'Policy' },
		live: { status: 'published' },
		item: 'published document',
		extra: async () => ({
			categoryId: (await create('document_categories', 'documentCategory', NAMES)).id,
			tier: 'request'
		}),
		listed: async (db, opts) => {
			const { listPortalDocuments } = await import('../../src/lib/server/content/documents');
			return (await listPortalDocuments(db, opts)).flatMap((category) => category.documents);
		}
	},
	{
		plural: 'certifications',
		table: 'certification',
		texts: { scope: 'Everything' },
		live: { published: true },
		item: 'published certification',
		extra: async () => ({ framework: 'ISO 27001', issuer: null }),
		listed: async (db, opts) => {
			const { listPublicCertifications } =
				await import('../../src/lib/server/content/certifications');
			return listPublicCertifications(db, opts);
		}
	},
	{
		plural: 'subprocessors',
		table: 'subprocessor',
		texts: { purpose: 'Hosting', dataCategories: 'All' },
		live: { published: true },
		item: 'published subprocessor',
		extra: async () => ({ name: 'H', legalEntity: 'H GmbH', country: 'DE', region: 'EU' }),
		listed: async (db, opts) => {
			const { listPublicSubprocessors } =
				await import('../../src/lib/server/content/subprocessors');
			return (await listPublicSubprocessors(db, opts)).current;
		}
	},
	{
		plural: 'posture',
		table: 'postureStatement',
		texts: { label: 'MFA', statement: 'Everywhere' },
		live: { published: true },
		item: 'published posture statement',
		listed: async (db, opts) => {
			const { listPublicPostureStatements } = await import('../../src/lib/server/content/posture');
			return listPublicPostureStatements(db, opts);
		}
	},
	{
		plural: 'updates',
		table: 'updatePost',
		texts: { title: 'Notice', body: 'Text' },
		live: { publishedAt: new Date('2026-12-01T09:30:00Z') },
		item: 'published update',
		extra: async () => ({ kind: 'advisory' }),
		listed: async (db, opts) => {
			const { listPublicUpdates } = await import('../../src/lib/server/content/updates');
			return listPublicUpdates(db, opts);
		}
	}
];

async function create(
	plural: string,
	table: string,
	translations: Record<string, Texts>,
	extra: Record<string, unknown> = {}
): Promise<Row> {
	const { schema } = await opsModules();
	const row = await run(`${plural}.create`, inConsole(staffId), {
		slug: `first-${randomUUID().slice(0, 8)}`,
		...extra,
		translations
	});
	created.push({ table: schema[table as 'control'], id: row.id });
	return row;
}

let place = 0;

async function publishedWith(kind: Kind, locales: readonly string[]): Promise<Row> {
	const { db, schema } = await opsModules();
	const row = await create(
		kind.plural,
		kind.table,
		Object.fromEntries(locales.map((locale) => [locale, kind.texts])),
		await kind.extra?.()
	);
	const table = schema[kind.table as 'control'];
	// The home page shows six statements, and other files leave some.
	const first = kind.plural === 'posture' && { position: --place };
	await db
		.update(table)
		.set({ ...kind.live, ...first })
		.where(eq(table.id, row.id));
	return row;
}

async function shownIn(kind: Pick<Kind, 'listed'>, id: string): Promise<string[]> {
	const { db } = await opsModules();
	const shown: string[] = [];
	for (const locale of ['de', 'en']) {
		const rows = await kind.listed(db, { locale, defaultLocale: 'de' });
		if (rows.some((row) => row.id === id)) shown.push(locale);
	}
	return shown;
}

const write = (kind: Kind, item: Row, actor: unknown, translations: Record<string, Texts>) =>
	run(`${kind.plural}.set_translations`, actor, {
		id: item.id,
		expectedUpdatedAt: item.updatedAt,
		translations
	});

async function pendingOf(refusal: unknown) {
	expect(refusal).toMatchObject({ code: 'confirmation_required' });
	const { db, schema } = await opsModules();
	const [row] = await db
		.select()
		.from(schema.pendingAction)
		.where(eq(schema.pendingAction.id, (refusal as { pendingActionId: string }).pendingActionId));
	return row!;
}

describe.each(KINDS)('the first text of a published item: $plural', (kind) => {
	it.each([
		['the first one', [], 'en', 'English', ['en']],
		['the first one, in the default language', [], 'de', 'German and English', ['de', 'en']],
		['the default language after another', ['en'], 'de', 'German', ['de', 'en']]
	] as const)('an agent adding %s waits, and it shows once confirmed', async (...given) => {
		const [, stored, locale, readers, shown] = given;
		const { db, schema, confirmPendingAction } = await opsModules();
		const item = await publishedWith(kind, stored);
		const before = await shownIn(kind, item.id);
		expect(before).toEqual(stored);

		const refusal = await write(kind, item, agent, { [locale]: kind.texts }).catch(
			(error: unknown) => error
		);
		expect(await shownIn(kind, item.id)).toEqual(before);
		const pending = await pendingOf(refusal);
		expect(pending.description).toContain(`Add the text of the ${kind.item} `);
		expect(pending.description).toContain(` in ${locale === 'de' ? 'German' : 'English'}; `);
		expect(pending.description).toContain(` on the portal in ${readers}`);

		expect(
			await confirmPendingAction(db, { id: pending.id, staffId, via: 'console' })
		).toMatchObject({ outcome: 'confirmed' });
		expect(await shownIn(kind, item.id)).toEqual(shown);
		const events = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.subjectId, item.id),
					inArray(schema.auditEvent.actorGrantId, people.grants)
				)
			);
		expect(events).toEqual([
			{ meta: expect.objectContaining({ locales: [locale], confirmedVia: 'console' }) }
		]);
	});

	it('it is the only text its call changes', async () => {
		const item = await publishedWith(kind, ['en']);
		const [first] = Object.keys(kind.texts);
		expect(
			await caught(
				write(kind, item, agent, { de: kind.texts, en: { ...kind.texts, [first!]: 'Edited' } })
			)
		).toMatchObject({ code: 'invalid', field: 'translations' });
		await pendingOf(await caught(write(kind, item, agent, { de: kind.texts, en: kind.texts })));
	});

	it('an agent writes without asking what makes nothing appear', async () => {
		const [first] = Object.keys(kind.texts);
		const readable = await publishedWith(kind, ['de']);
		await write(kind, readable, agent, {
			de: { ...kind.texts, [first!]: 'Edited' },
			en: kind.texts
		});
		const draft = await create(kind.plural, kind.table, {}, await kind.extra?.());
		await write(kind, draft, agent, { de: kind.texts });
	});

	it('an API client needs content:publish, and the console asks nobody', async () => {
		const item = await publishedWith(kind, []);
		expect(
			await caught(write(kind, item, await client(['content:write']), { de: kind.texts }))
		).toMatchObject({ code: 'forbidden', scope: 'content:publish' });
		expect(await shownIn(kind, item.id)).toEqual([]);
		await write(kind, item, await client(['content:write', 'content:publish']), {
			de: kind.texts
		});
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
		const other = await publishedWith(kind, []);
		await write(kind, other, inConsole(staffId), { de: kind.texts });
	});
});

describe.each([
	{ kind: 'controls', plural: 'control_groups', owner: 'groupId', holder: 'control group' },
	{
		kind: 'documents',
		plural: 'document_categories',
		owner: 'categoryId',
		holder: 'document category'
	},
	{ kind: 'answers', plural: 'answer_categories', owner: 'categoryId', holder: null }
])('the first readable name of what holds published items: $plural', (given) => {
	const kind = KINDS.find((entry) => entry.plural === given.kind)!;

	/** As a change of DEFAULT_LOCALE leaves it: the default language has no name. */
	async function heldWithout(locale: string) {
		const { db, schema } = await opsModules();
		const item = await publishedWith(kind, ['de', 'en']);
		const id = item[given.owner] as string;
		const [table, owner] = {
			control_groups: [
				schema.controlGroupTranslation,
				schema.controlGroupTranslation.groupId
			] as const,
			document_categories: [
				schema.documentCategoryTranslation,
				schema.documentCategoryTranslation.categoryId
			] as const,
			answer_categories: [
				schema.answerCategoryTranslation,
				schema.answerCategoryTranslation.categoryId
			] as const
		}[given.plural]!;
		await db.delete(table).where(and(eq(owner, id), eq(table.locale, locale)));
		const rows = (await run(`${given.plural}.list`, agent, {})) as unknown as Row[];
		return { item, holder: rows.find((row) => row.id === id)! };
	}
	const name = (holder: Row, actor: unknown, translations: Record<string, Texts>) =>
		run(`${given.plural}.update`, actor, {
			id: holder.id,
			expectedUpdatedAt: holder.updatedAt,
			translations
		});

	it.runIf(given.holder)('waits, alone, and shows them once confirmed', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const { item, holder } = await heldWithout('de');
		expect(await shownIn(kind, item.id)).toEqual(['en']);

		const refusal = await name(holder, agent, { de: { name: 'Neu' } }).catch(
			(error: unknown) => error
		);
		expect(await shownIn(kind, item.id)).toEqual(['en']);
		const pending = await pendingOf(refusal);
		expect(pending.description).toBe(
			`Add the name of the ${given.holder} \u201cAccess\u201d, which holds published ${given.kind}, in German; what it holds can then appear on the portal in German, where it has had no name`
		);
		expect(
			await caught(name(holder, agent, { de: { name: 'Neu' }, en: { name: 'New' } }))
		).toMatchObject({ code: 'invalid', field: 'translations' });
		expect(
			await caught(name(holder, await client(['content:write']), { de: { name: 'Neu' } }))
		).toMatchObject({ code: 'forbidden', scope: 'content:publish' });

		await confirmPendingAction(db, { id: pending.id, staffId, via: 'console' });
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
	});

	it.runIf(!given.holder)('changes nothing readers see, so it does not wait', async () => {
		const { item, holder } = await heldWithout('de');
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
		await name(holder, agent, { de: { name: 'Neu' } });
	});

	const move = (item: Row, actor: unknown, to: string, change: object = {}) =>
		run(`${given.kind}.update`, actor, {
			id: item.id,
			expectedUpdatedAt: item.updatedAt,
			slug: item.slug,
			[given.owner]: to,
			ownerStaffId: null,
			reviewIntervalDays: null,
			tier: 'request',
			...(given.kind === 'controls' && { tier: undefined, status: 'implemented', evidence: [] }),
			...(given.kind === 'documents' && { groupIds: [] }),
			...(given.kind !== 'documents' && { published: true }),
			...(given.kind === 'answers' && { tier: 'public' }),
			...change
		});

	it('a move out of it waits, alone, where it changes who can read the item', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const { item } = await heldWithout('de');
		const { holder: target } = await heldWithout('en');
		if (!given.holder) {
			await move(item, agent, target.id);
			return;
		}

		const refusal = await move(item, agent, target.id).catch((error: unknown) => error);
		expect(await shownIn(kind, item.id)).toEqual(['en']);
		const pending = await pendingOf(refusal);
		expect(pending.description).toMatch(
			given.kind === 'documents'
				? /^Move the published document \u201c\w+\u201d \[[a-z0-9-]+\] to \u201cZugang\u201d; it can then appear on the portal in German, where it has not appeared$/
				: /^Move the published \w+ \u201c\w+\u201d to \u201cZugang\u201d; it can then appear on the portal in German, where it has not appeared$/
		);
		expect(await caught(move(item, agent, target.id, { ownerStaffId: staffId }))).toMatchObject({
			code: 'invalid',
			field: given.owner
		});
		expect(await caught(move(item, await client(['content:write']), target.id))).toMatchObject({
			code: 'forbidden',
			scope: 'content:publish'
		});

		await confirmPendingAction(db, { id: pending.id, staffId, via: 'console' });
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
	});

	it.runIf(given.kind === 'documents')('so does a move into it', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const { item } = await heldWithout('en');
		const { holder: target } = await heldWithout('de');

		const refusal = await move(item, agent, target.id).catch((error: unknown) => error);
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
		const pending = await pendingOf(refusal);
		expect(pending.description).toMatch(
			/ to \u201cAccess\u201d; it is then no longer listed on the portal in German$/
		);
		await confirmPendingAction(db, { id: pending.id, staffId, via: 'console' });
		expect(await shownIn(kind, item.id)).toEqual(['en']);
	});

	it('a move to one that does not exist is refused, never queued', async () => {
		const { item } = await heldWithout('en');
		expect(await caught(move(item, agent, randomUUID()))).toMatchObject({
			code: 'invalid',
			field: given.owner
		});
	});

	it('a move that leaves the readers as they are does not wait', async () => {
		const { item } = await heldWithout('en');
		const { holder: target } = await heldWithout('en');
		await move(item, agent, target.id);
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
	});

	it('a further name does not wait', async () => {
		const { item, holder } = await heldWithout('en');
		expect(await shownIn(kind, item.id)).toEqual(['de', 'en']);
		await name(holder, agent, { de: { name: 'Neu' }, en: { name: 'New' } });
	});
});

it('the text of a published control its status hides does not wait', async () => {
	const { db, schema } = await opsModules();
	const kind = KINDS.find((entry) => entry.plural === 'controls')!;
	const item = await publishedWith(kind, []);
	await db
		.update(schema.control)
		.set({ status: 'not_applicable' })
		.where(eq(schema.control.id, item.id));
	await write(kind, item, agent, { de: kind.texts });
	expect(await shownIn(kind, item.id)).toEqual([]);
});

it('the first name of a published agreement does not wait: readers see it without one', async () => {
	const { db, schema } = await opsModules();
	const { agreementTitles } = await import('../../src/lib/server/nda/names');
	const adminId = await people.person('admin');
	const template = await run('agreements.create', inConsole(adminId), {
		slug: `first-${randomUUID().slice(0, 8)}`,
		translations: {}
	});
	created.push({ table: schema.ndaTemplate, id: template.id });
	const [version] = await db
		.insert(schema.ndaTemplateVersion)
		.values({ templateId: template.id, version: 1, effectiveFrom: new Date() })
		.returning({ id: schema.ndaTemplateVersion.id });
	created.push({ table: schema.ndaTemplateVersion, id: version!.id });

	expect((await agreementTitles(db, [template.id], 'en')).get(template.id)).toBeTruthy();
	await run('agreements.set_translations', await people.agentOf(adminId), {
		id: template.id,
		expectedUpdatedAt: template.updatedAt,
		translations: { de: { name: 'NDA' } }
	});
});

describe('a request to show an item that has no text says so', () => {
	const flags = { ownerStaffId: null, reviewIntervalDays: null };
	const asks: {
		plural: string;
		name?: string;
		input: (row: Row) => object;
		note?: string;
	}[] = [
		{
			plural: 'controls',
			input: ({ groupId }) => ({
				groupId,
				status: 'implemented',
				evidence: [],
				...flags,
				published: true
			})
		},
		{
			plural: 'answers',
			input: ({ categoryId, tier }) => ({ categoryId, tier, ...flags, published: true })
		},
		{
			plural: 'documents',
			name: 'set_status',
			input: () => ({ status: 'published' }),
			note: '. It has no title in a language of the portal yet: the documents page does not list it until one is added'
		},
		{
			plural: 'certifications',
			input: ({ framework }) => ({
				framework,
				issuer: null,
				certificateDocumentId: null,
				validFrom: null,
				validUntil: null,
				...flags,
				published: true
			})
		},
		{
			plural: 'subprocessors',
			input: ({ name, legalEntity, country, region }) => ({
				name,
				legalEntity,
				country,
				region,
				domain: null,
				hostingProvider: null,
				dpaUrl: null,
				startedAt: null,
				endedAt: null,
				...flags,
				published: true
			})
		},
		{
			plural: 'posture',
			input: ({ status }) => ({
				status,
				linkKind: 'none',
				linkDocumentId: null,
				linkSection: null,
				linkUrl: null,
				published: true
			})
		}
	];

	let withdrawn: string[] = [];

	beforeAll(async () => {
		const { db, schema } = await opsModules();
		const statement = schema.postureStatement;
		withdrawn = (
			await db
				.update(statement)
				.set({ published: false })
				.where(eq(statement.published, true))
				.returning({ id: statement.id })
		).map((row) => row.id);
	});

	afterAll(async () => {
		const { db, schema } = await opsModules();
		await db
			.update(schema.postureStatement)
			.set({ published: true })
			.where(inArray(schema.postureStatement.id, withdrawn));
	});

	it.each(asks)('$plural', async ({ plural, name = 'update', input, note = NO_TEXT }) => {
		const kind = KINDS.find((entry) => entry.plural === plural)!;
		const ask = async (texts: Record<string, Texts>) => {
			const row = await create(plural, kind.table, texts, await kind.extra?.());
			const refusal = await caught(
				run(`${plural}.${name}`, agent, {
					id: row.id,
					expectedUpdatedAt: row.updatedAt,
					...(name === 'update' && { slug: row.slug }),
					...input(row)
				})
			);
			return (await pendingOf(refusal)).description;
		};
		const without = await ask({});
		expect(without).toMatch(/^Publish the /);
		expect(without.endsWith(note)).toBe(true);
		expect(await ask({ en: kind.texts })).not.toContain('It has no');
	});

	it('posture.reorder', async () => {
		const { db, schema } = await opsModules();
		const bare = await create('posture', 'postureStatement', {});
		const readable = await create('posture', 'postureStatement', {
			en: { label: 'Readable', statement: 'Yes' }
		});
		const rows = await db.select({ id: schema.postureStatement.id }).from(schema.postureStatement);
		const shown = [bare.id, readable.id];
		const refusal = await caught(
			run('posture.reorder', agent, {
				shown,
				hidden: rows.map((row) => row.id).filter((id) => !shown.includes(id))
			})
		);
		expect((await pendingOf(refusal)).description).toContain(
			`in this order: ${bare.slug} (readable in no language yet, and not shown until it is), \u201cReadable\u201d; `
		);
	});
});

async function client(scopes: ('content:write' | 'content:publish')[]) {
	const { db } = await opsModules();
	const store = await import('../../src/lib/server/service-principals/store');
	const { id } = await store.createPrincipal(db, {
		name: 'First text',
		description: '',
		scopes,
		labelIds: [],
		byStaffId: staffId
	});
	principals.push(id);
	const credential = await store.addSecretCredential(db, {
		principalId: id,
		expiresAt: null,
		byStaffId: staffId
	});
	if (typeof credential !== 'object' || credential === null) throw new Error('no credential');
	return {
		kind: 'service' as const,
		principalId: id,
		credentialId: credential.credentialId,
		tokenScopes: scopes
	};
}
