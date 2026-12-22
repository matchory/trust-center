import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

// The order is the whole list's, other files' rows included: move only a case's own, at the end.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-category-reorder-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		confirmPendingAction,
		setReviewedTypes
	};
}

type Schema = Awaited<ReturnType<typeof modules>>['schema'];

const KINDS = [
	{
		plural: 'control_groups',
		type: 'control_group',
		review: 'controls',
		table: (schema: Schema) => schema.controlGroup,
		holdPublished: async (db: Db, schema: Schema, id: string) => {
			const [row] = await db
				.insert(schema.control)
				.values({ slug: `reorder-${randomUUID().slice(0, 8)}`, groupId: id, published: true })
				.returning({ id: schema.control.id });
			held.push(() => db.delete(schema.control).where(eq(schema.control.id, row!.id)));
		}
	},
	{
		plural: 'document_categories',
		type: 'document_category',
		review: 'documents',
		table: (schema: Schema) => schema.documentCategory,
		holdPublished: async (db: Db, schema: Schema, id: string) => {
			const [row] = await db
				.insert(schema.document)
				.values({
					slug: `reorder-${randomUUID().slice(0, 8)}`,
					categoryId: id,
					tier: 'public',
					status: 'published'
				})
				.returning({ id: schema.document.id });
			held.push(() => db.delete(schema.document).where(eq(schema.document.id, row!.id)));
		}
	},
	{
		plural: 'answer_categories',
		type: 'answer_category',
		review: 'answers',
		table: (schema: Schema) => schema.answerCategory,
		holdPublished: async (db: Db, schema: Schema, id: string) => {
			const [row] = await db
				.insert(schema.answer)
				.values({ slug: `reorder-${randomUUID().slice(0, 8)}`, categoryId: id, published: true })
				.returning({ id: schema.answer.id });
			held.push(() => db.delete(schema.answer).where(eq(schema.answer.id, row!.id)));
		}
	}
] as const;

type Db = Awaited<ReturnType<typeof modules>>['db'];
type Kind = (typeof KINDS)[number];

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const created = new Map<Kind, string[]>(KINDS.map((kind) => [kind, []]));
// Removed before the category, so that its cascade is not what removes them.
const held: (() => Promise<unknown>)[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	for (const remove of held) await remove();
	for (const kind of KINDS) {
		const ids = created.get(kind)!;
		const table = kind.table(schema);
		if (ids.length > 0) await db.delete(table).where(inArray(table.id, ids));
	}
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

async function person(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	return id;
}

async function agentOf(staffId: string) {
	const { db, schema } = await modules();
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
	clients.push(client!.id);
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: schema.oauthGrant.id });
	grants.push(grant!.id);
	return {
		kind: 'staff' as const,
		staffId,
		via: { kind: 'oauth' as const, grantId: grant!.id, clientHost: 'agent.example' }
	};
}

const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});
type Actor = ReturnType<typeof inConsole> | Awaited<ReturnType<typeof agentOf>>;

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected a refusal');
}

type Row = { id: string; slug: string; position: number; updatedAt: string };

const withTail = (all: string[], ids: string[]) => [
	...all.filter((id) => !ids.includes(id)),
	...ids
];

describe.each(KINDS)('reordering $plural', (kind) => {
	async function order(actor: Actor) {
		return ((await run(`${kind.plural}.list`, actor, {})) as Row[]).map((row) => row.id);
	}

	async function three(actor: Actor) {
		const rows: Row[] = [];
		const suffix = randomUUID().slice(0, 8);
		for (const name of ['A', 'B', 'C']) {
			const row = (await run(`${kind.plural}.create`, actor, {
				translations: { de: { name: `${name} ${suffix}` } }
			})) as Row;
			created.get(kind)!.push(row.id);
			rows.push(row);
		}
		return { rows, all: await order(actor), suffix };
	}

	async function reorderEvents(ids: string[]) {
		const { db, schema } = await modules();
		const rows = await db
			.select()
			.from(schema.auditEvent)
			.where(eq(schema.auditEvent.action, `${kind.type}.reordered`));
		return rows.filter(
			(row) => JSON.stringify((row.meta as { ids?: string[] } | null)?.ids) === JSON.stringify(ids)
		);
	}

	it('a row at the largest position does not stop a new one', async () => {
		const { db, schema } = await modules();
		const table = kind.table(schema);
		const actor = inConsole(await person());
		const [last] = await db
			.insert(table)
			.values({ slug: `a-last-${randomUUID().slice(0, 8)}`, position: 2_147_483_647 })
			.returning({ id: table.id });
		try {
			const made = (await run(`${kind.plural}.create`, actor, {
				translations: { de: { name: `Neu ${randomUUID().slice(0, 8)}` } }
			})) as Row;
			created.get(kind)!.push(made.id);
			expect((await order(actor)).slice(-2)).toEqual([last!.id, made.id]);
		} finally {
			await db.delete(table).where(eq(table.id, last!.id));
		}
	});

	it('reorder writes the order and leaves every version alone', async () => {
		const id = await person();
		const { rows, all } = await three(inConsole(id));
		const [a, b, c] = rows;
		const before = (await run(`${kind.plural}.list`, inConsole(id), {})) as Row[];
		const ids = withTail(all, [c!.id, a!.id, b!.id]);

		const result = (await run(`${kind.plural}.reorder`, inConsole(id), { ids })) as Row[];

		expect(result.map((row) => row.id)).toEqual(ids);
		expect(result.map((row) => row.position)).toEqual(ids.map((_, index) => index));
		const after = (await run(`${kind.plural}.list`, inConsole(id), {})) as Row[];
		const version = (list: Row[]) => Object.fromEntries(list.map((row) => [row.id, row.updatedAt]));
		expect(version(after)).toEqual(version(before));
		const [event] = await reorderEvents(ids);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: kind.type,
			subjectId: null,
			meta: { ids }
		});
	});

	it('reorder refuses a list that is not exactly every one, and writes nothing', async () => {
		const id = await person();
		const { rows, all } = await three(inConsole(id));
		const [a, b] = rows.map((row) => row.id);
		const before = await order(inConsole(id));

		for (const ids of [all.filter((other) => other !== b), [...all, randomUUID()], [...all, a!]]) {
			expect(
				await caught(run(`${kind.plural}.reorder`, inConsole(id), { ids })),
				JSON.stringify(ids)
			).toMatchObject({ code: 'precondition', field: 'ids' });
			expect(await reorderEvents(ids)).toEqual([]);
		}
		expect(await order(inConsole(id))).toEqual(before);
	});

	it('an expectedOrder that is not the current one is a conflict', async () => {
		const id = await person();
		const { rows, all } = await three(inConsole(id));
		const [a, b, c] = rows.map((row) => row.id);
		const ids = withTail(all, [c!, b!, a!]);
		expect(
			await caught(
				run(`${kind.plural}.reorder`, inConsole(id), {
					ids,
					expectedOrder: withTail(all, [b!, a!, c!])
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		expect(await order(inConsole(id))).toEqual(all);
	});

	it('an agent reorders at once; under review, moving one that holds a published item waits', async () => {
		const { db, schema, setReviewedTypes } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { rows, all, suffix } = await three(inConsole(id));
		const [a, b, c] = rows.map((row) => row.id);

		const first = withTail(all, [b!, a!, c!]);
		await run(`${kind.plural}.reorder`, agent, { ids: first });
		expect(await reorderEvents(first)).toHaveLength(1);

		await kind.holdPublished(db, schema, a!);
		await setReviewedTypes(db, [kind.review]);
		try {
			// A holds something published and keeps its place, so nothing waits.
			const moved = withTail(first, [c!, a!, b!]);
			await run(`${kind.plural}.reorder`, agent, { ids: moved });
			expect(await order(inConsole(id))).toEqual(moved);

			const ids = withTail(moved, [c!, b!, a!]);
			const refusal = (await caught(run(`${kind.plural}.reorder`, agent, { ids }))) as {
				code: string;
				pendingActionId: string;
			};
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select({
					description: schema.pendingAction.description,
					input: schema.pendingAction.input
				})
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toMatch(
				new RegExp(`\u201cC ${suffix}\u201d, \u201cB ${suffix}\u201d, \u201cA ${suffix}\u201d$`)
			);
			expect(waiting!.input).toMatchObject({ expectedOrder: moved });
			expect(await reorderEvents(ids)).toEqual([]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a confirmed pending reorder applies, and one confirmed after the order changed fails', async () => {
		const { db, schema, confirmPendingAction, setReviewedTypes } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { rows, all } = await three(inConsole(id));
		const [a, b, c] = rows.map((row) => row.id);
		await kind.holdPublished(db, schema, a!);
		await setReviewedTypes(db, [kind.review]);
		try {
			const ids = withTail(all, [c!, b!, a!]);
			const confirmed = (await caught(run(`${kind.plural}.reorder`, agent, { ids }))) as {
				pendingActionId: string;
			};
			expect(
				await confirmPendingAction(db, {
					id: confirmed.pendingActionId,
					staffId: id,
					via: 'console'
				})
			).toEqual({ outcome: 'confirmed' });
			expect(await order(inConsole(id))).toEqual(ids);
			const [event] = await reorderEvents(ids);
			expect(event?.meta).toEqual({
				ids,
				confirmedVia: 'console',
				confirmedBy: id,
				pendingActionId: confirmed.pendingActionId
			});

			const next = withTail(ids, [a!, b!, c!]);
			const stale = (await caught(run(`${kind.plural}.reorder`, agent, { ids: next }))) as {
				pendingActionId: string;
			};
			const theirs = withTail(ids, [b!, a!, c!]);
			await run(`${kind.plural}.reorder`, inConsole(id), { ids: theirs });
			expect(
				await confirmPendingAction(db, { id: stale.pendingActionId, staffId: id, via: 'console' })
			).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedOrder' } });
			expect(await order(inConsole(id))).toEqual(theirs);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it("under review, an agent's list that is not every one is refused at once, and nothing waits", async () => {
		const { db, schema, setReviewedTypes } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { rows, all } = await three(inConsole(id));
		const [a, b] = rows.map((row) => row.id);
		await kind.holdPublished(db, schema, a!);
		await setReviewedTypes(db, [kind.review]);
		try {
			for (const wrong of [all.filter((other) => other !== b), [...all, randomUUID()]]) {
				expect(
					await caught(run(`${kind.plural}.reorder`, agent, { ids: wrong })),
					JSON.stringify(wrong)
				).toMatchObject({ code: 'precondition', field: 'ids' });
			}
			expect(
				await db
					.select()
					.from(schema.pendingAction)
					.where(eq(schema.pendingAction.grantId, agent.via.grantId))
			).toEqual([]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});
});
