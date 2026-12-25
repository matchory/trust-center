import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq, inArray } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inConsole, opsModules, trackPeople } from '../helpers/ops';

const people = trackPeople();
const items: { table: PgTable; id: string }[] = [];
const holders: { table: PgTable; id: string }[] = [];
let staffId: string;
let withdrawn: string[] = [];

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'en',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-transitions-'))
	});
	staffId = await people.person('admin');
	// The home page has six places, and other files leave some statements on it.
	const { db, schema } = await opsModules();
	withdrawn = (
		await db
			.update(schema.postureStatement)
			.set({ published: false })
			.where(eq(schema.postureStatement.published, true))
			.returning({ id: schema.postureStatement.id })
	).map((row) => row.id);
});

afterAll(async () => {
	const { db, schema } = await opsModules();
	for (const { table, id } of [...items, ...holders]) {
		await db.delete(table).where(eq((table as PgTable & { id: PgColumn }).id, id));
	}
	await db
		.update(schema.postureStatement)
		.set({ published: true })
		.where(inArray(schema.postureStatement.id, withdrawn));
	await people.release();
});

type Row = Record<string, unknown> & { id: string; slug: string; updatedAt: string };
type Settings = Record<string, unknown>;

async function run(name: string, input: unknown) {
	const { getOperation, runOperation } = await opsModules();
	return (await runOperation(getOperation(name)!, inConsole(staffId) as never, input, {
		locale: 'en'
	})) as Row;
}

async function create(plural: string, table: string, input: Settings, into = items): Promise<Row> {
	const { schema } = await opsModules();
	const row = await run(`${plural}.create`, {
		slug: `move-${randomUUID().slice(0, 8)}`,
		...input
	});
	into.push({ table: schema[table as 'control'], id: row.id });
	return row;
}

async function eventsOf(id: string) {
	const { db, schema } = await opsModules();
	const rows = await db
		.select({
			action: schema.auditEvent.action,
			meta: schema.auditEvent.meta,
			actorType: schema.auditEvent.actorType
		})
		.from(schema.auditEvent)
		.where(eq(schema.auditEvent.subjectId, id))
		.orderBy(asc(schema.auditEvent.seq));
	return rows.filter((row) => !row.action.endsWith('.created'));
}

const actionsOf = async (id: string) => (await eventsOf(id)).map((event) => event.action);

const NAMES = { translations: { en: { name: 'Access' } } };
const REVIEW = { ownerStaffId: null, reviewIntervalDays: null };
const PAST = '2026-05-01T08:30:15.500Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

interface Kind {
	plural: string;
	table: string;
	type: string;
	settings: () => Promise<{ create: Settings; update: Settings }>;
	steps: [change: Settings, event: 'published' | 'withdrawn' | 'updated'][];
}

const PUBLISH_STEPS: Kind['steps'] = [
	[{ slug: 'a' }, 'updated'],
	[{ published: true }, 'published'],
	[{ slug: 'b' }, 'updated'],
	[{ published: false }, 'withdrawn'],
	[{ slug: 'c' }, 'updated'],
	[{ published: true, slug: 'd' }, 'published']
];

const KINDS: Kind[] = [
	{
		plural: 'controls',
		table: 'control',
		type: 'control',
		settings: async () => {
			const group = await create('control_groups', 'controlGroup', NAMES, holders);
			const both = { groupId: group.id, status: 'implemented' };
			return { create: both, update: { ...both, published: false, evidence: [], ...REVIEW } };
		},
		steps: [
			...PUBLISH_STEPS,
			[{ status: 'in_progress' }, 'updated'],
			[{ status: 'not_applicable' }, 'withdrawn'],
			[{ slug: 'e' }, 'updated'],
			[{ status: 'planned' }, 'published'],
			[{ published: false, status: 'not_applicable' }, 'withdrawn'],
			[{ published: true }, 'updated'],
			[{ published: false }, 'updated']
		]
	},
	{
		plural: 'answers',
		table: 'answer',
		type: 'answer',
		settings: async () => {
			const category = await create('answer_categories', 'answerCategory', NAMES, holders);
			const both = { categoryId: category.id, tier: 'public' };
			return { create: both, update: { ...both, published: false, ...REVIEW } };
		},
		steps: [
			...PUBLISH_STEPS,
			[{ tier: 'request' }, 'updated'],
			[{ published: false }, 'withdrawn'],
			[{ published: true }, 'published']
		]
	},
	{
		plural: 'certifications',
		table: 'certification',
		type: 'certification',
		settings: async () => {
			const both = { framework: 'ISO 27001', issuer: null };
			return {
				create: both,
				update: {
					...both,
					published: false,
					certificateDocumentId: null,
					validFrom: '2026-01-01',
					validUntil: '2027-01-01',
					...REVIEW
				}
			};
		},
		steps: PUBLISH_STEPS
	},
	{
		plural: 'subprocessors',
		table: 'subprocessor',
		type: 'subprocessor',
		settings: async () => {
			const both = { name: 'H', legalEntity: 'H GmbH', country: 'DE', region: 'EU' };
			return {
				create: both,
				update: {
					...both,
					published: false,
					domain: null,
					hostingProvider: null,
					dpaUrl: null,
					startedAt: '2026-01-01',
					endedAt: null,
					...REVIEW
				}
			};
		},
		steps: [...PUBLISH_STEPS, [{ endedAt: '2026-06-01' }, 'updated']]
	},
	{
		plural: 'posture',
		table: 'postureStatement',
		type: 'posture',
		settings: async () => ({
			create: {},
			update: {
				status: 'current',
				linkKind: 'none',
				linkDocumentId: null,
				linkSection: null,
				linkUrl: null,
				published: false
			}
		}),
		steps: PUBLISH_STEPS
	},
	{
		plural: 'updates',
		table: 'updatePost',
		type: 'update',
		settings: async () => ({
			create: { kind: 'advisory' },
			update: { kind: 'advisory', publishedAt: null, subprocessors: [] }
		}),
		steps: [
			[{ publishedAt: FUTURE }, 'updated'],
			[{ publishedAt: null }, 'updated'],
			[{ publishedAt: PAST }, 'published'],
			[{ slug: 'a' }, 'updated'],
			[{ publishedAt: '2026-05-02T08:30:00.000Z' }, 'updated'],
			[{ publishedAt: FUTURE }, 'withdrawn'],
			[{ publishedAt: PAST }, 'published'],
			[{ publishedAt: null }, 'withdrawn']
		]
	},
	{
		plural: 'documents',
		table: 'document',
		type: 'document',
		settings: async () => {
			const category = await create('document_categories', 'documentCategory', NAMES, holders);
			const both = { categoryId: category.id, tier: 'request' };
			return { create: both, update: { ...both, groupIds: [], ...REVIEW } };
		},
		steps: [[{ slug: 'a' }, 'updated']]
	}
];

describe.each(KINDS)('the settings of $plural', (kind) => {
	it('record a publish and a withdrawal once, and everything else as an update', async () => {
		const settings = await kind.settings();
		let row = await create(kind.plural, kind.table, settings.create);
		// The first save sets what a new item does not have yet.
		let now: Settings = { ...settings.update, slug: `${row.slug}-first` };
		const save = async (change: Settings) => {
			now = { ...now, ...change };
			row = await run(`${kind.plural}.update`, {
				...now,
				id: row.id,
				expectedUpdatedAt: row.updatedAt
			});
		};
		await save({});
		for (const [{ slug, ...change }] of kind.steps) {
			await save({ ...change, ...(slug ? { slug: `${row.slug}-${slug as string}` } : {}) });
		}
		expect(await actionsOf(row.id)).toEqual(
			['updated', ...kind.steps.map(([, event]) => event)].map((event) => `${kind.type}.${event}`)
		);
	});

	it('record nothing and keep the version when a save changes nothing', async () => {
		const { db, schema } = await opsModules();
		const settings = await kind.settings();
		const created = await create(kind.plural, kind.table, settings.create);
		const live = 'published' in settings.update && { published: true };
		const input = { ...settings.update, ...live, id: created.id, slug: `${created.slug}-x` };
		const first = await run(`${kind.plural}.update`, {
			...input,
			expectedUpdatedAt: created.updatedAt
		});
		const table = schema[kind.table as 'control'];
		const stored = () => db.select().from(table).where(eq(table.id, created.id));
		const before = await stored();
		const events = await eventsOf(created.id);

		const again = await run(`${kind.plural}.update`, {
			...input,
			expectedUpdatedAt: first.updatedAt
		});
		expect(again).toEqual(first);
		expect(await stored()).toEqual(before);
		expect(await eventsOf(created.id)).toEqual(events);
	});
});

it('a save of an agreement that keeps its slug records nothing', async () => {
	const created = await create('agreements', 'ndaTemplate', NAMES);
	const again = await run('agreements.update', {
		id: created.id,
		slug: created.slug,
		expectedUpdatedAt: created.updatedAt
	});
	expect(again).toEqual(created);
	expect(await actionsOf(created.id)).toEqual([]);
});

it('evidence, access groups and announced subprocessors count as changes', async () => {
	const { db, schema } = await opsModules();
	const kind = (plural: string) => KINDS.find((entry) => entry.plural === plural)!;
	const [group] = await db
		.insert(schema.accessGroup)
		.values({ slug: `move-${randomUUID().slice(0, 8)}` })
		.returning({ id: schema.accessGroup.id });
	holders.push({ table: schema.accessGroup, id: group!.id });
	const make = async (plural: string) => {
		const { create: input, update } = await kind(plural).settings();
		return { row: await create(plural, kind(plural).table, input), update };
	};
	const document = await make('documents');
	const subprocessor = await make('subprocessors');
	const control = await make('controls');
	const post = await make('updates');

	for (const [plural, { row, update }, change] of [
		['documents', document, { groupIds: [group!.id] }],
		['controls', control, { evidence: [document.row.id] }],
		['updates', post, { subprocessors: [{ id: subprocessor.row.id, direction: 'added' }] }]
	] as const) {
		let { updatedAt } = row;
		for (let save = 0; save < 2; save++) {
			({ updatedAt } = await run(`${plural}.update`, {
				...update,
				...change,
				id: row.id,
				slug: row.slug,
				expectedUpdatedAt: updatedAt
			}));
		}
		expect(await actionsOf(row.id)).toEqual([`${kind(plural).type}.updated`]);
	}
});

it('arranging the home page records each statement it shows or withdraws', async () => {
	const { db, schema } = await opsModules();
	const first = await create('posture', 'postureStatement', {});
	const second = await create('posture', 'postureStatement', {});
	const all = (await db.select({ id: schema.postureStatement.id }).from(schema.postureStatement))
		.map((row) => row.id)
		.filter((id) => id !== first.id && id !== second.id);
	await run('posture.reorder', { shown: [first.id], hidden: [second.id, ...all] });
	await run('posture.reorder', { shown: [second.id], hidden: [first.id, ...all] });

	expect(await actionsOf(first.id)).toEqual(['posture.published', 'posture.withdrawn']);
	expect(await actionsOf(second.id)).toEqual(['posture.published']);
});

describe('an update whose date comes', () => {
	const record = async () => {
		const { db } = await opsModules();
		const { recordDueUpdates } = await import('../../src/lib/server/ops/content/updates');
		await recordDueUpdates(db);
	};
	const due = async (id: string) => {
		const { db, schema } = await opsModules();
		await db
			.update(schema.updatePost)
			.set({ publishedAt: new Date(Date.now() - 1000) })
			.where(eq(schema.updatePost.id, id));
	};
	const scheduled = async () => {
		const row = await create('updates', 'updatePost', { kind: 'advisory' });
		return run('updates.update', {
			id: row.id,
			expectedUpdatedAt: row.updatedAt,
			slug: row.slug,
			kind: 'advisory',
			publishedAt: FUTURE,
			subprocessors: []
		});
	};

	it('is recorded as published by the system, once and only then', async () => {
		const row = await scheduled();
		await record();
		expect(await actionsOf(row.id)).toEqual(['update.updated']);

		await due(row.id);
		await record();
		await record();
		const events = await eventsOf(row.id);
		expect(events.map((event) => event.action)).toEqual(['update.updated', 'update.published']);
		expect(events[1]).toMatchObject({
			actorType: 'system',
			meta: { slug: row.slug, kind: 'advisory', subprocessorIds: [] }
		});
	});

	it('is recorded again after it was withdrawn, and not after a person published it', async () => {
		const row = await scheduled();
		const save = async (publishedAt: string | null, updatedAt: string) =>
			run('updates.update', {
				id: row.id,
				expectedUpdatedAt: updatedAt,
				slug: row.slug,
				kind: 'advisory',
				publishedAt,
				subprocessors: []
			});
		const live = await save(PAST, row.updatedAt);
		await record();
		const back = await save(FUTURE, live.updatedAt);
		expect(back.publishedAt).toBe(FUTURE);
		await due(row.id);
		await record();
		expect(await actionsOf(row.id)).toEqual([
			'update.updated',
			'update.published',
			'update.withdrawn',
			'update.published'
		]);
	});
});
