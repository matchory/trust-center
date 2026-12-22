import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-documents-order-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	return { db: getDb(), schema, getOperation, runOperation, confirmPendingAction };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const categories: string[] = [];

// Pins are one list for the whole table.
afterEach(async () => {
	const { db, schema } = await modules();
	if (categories.length === 0) return;
	await db
		.update(schema.document)
		.set({ pinPosition: null })
		.where(inArray(schema.document.categoryId, categories));
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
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

type Row = {
	id: string;
	slug: string;
	categoryId: string;
	status: string;
	position: number;
	pinPosition: number | null;
	updatedAt: string;
};

async function categoryOf(actor: Actor, titles: string[]) {
	const { db, schema } = await modules();
	const [category] = await db
		.insert(schema.documentCategory)
		.values({ slug: `order-cat-${randomUUID().slice(0, 8)}` })
		.returning({ id: schema.documentCategory.id });
	categories.push(category!.id);
	await db
		.insert(schema.documentCategoryTranslation)
		.values({ categoryId: category!.id, locale: 'en', name: 'Reports' });
	const rows: Row[] = [];
	for (const title of titles) {
		rows.push(
			(await run('documents.create', actor, {
				categoryId: category!.id,
				tier: 'public',
				translations: { en: { title } }
			})) as Row
		);
	}
	return { category: category!.id, rows };
}

const read = async (actor: Actor, ids: string[]) =>
	Promise.all(ids.map(async (id) => (await run('documents.get', actor, { id })) as Row));

async function events(action: string, subjectId?: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.action, action),
				subjectId === undefined
					? isNull(schema.auditEvent.subjectId)
					: eq(schema.auditEvent.subjectId, subjectId)
			)
		);
}

async function pendingDescription(id: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select({ description: schema.pendingAction.description })
		.from(schema.pendingAction)
		.where(eq(schema.pendingAction.id, id));
	return row!.description;
}

async function publish(actor: Actor, row: Row) {
	const [current] = await read(actor, [row.id]);
	return run('documents.set_status', actor, {
		id: row.id,
		expectedUpdatedAt: current!.updatedAt,
		status: 'published'
	});
}

async function pinsNow() {
	const { db, schema } = await modules();
	const rows = await db
		.select({ id: schema.document.id, pin: schema.document.pinPosition })
		.from(schema.document)
		.orderBy(schema.document.pinPosition);
	return rows.filter((row) => row.pin !== null).map((row) => row.id);
}

describe('documents.reorder', () => {
	it('a new document goes last in its category, and one moved to another category goes last there', async () => {
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		expect(rows.map((row) => row.position)).toEqual([0, 1, 2]);

		const { rows: other } = await categoryOf(inConsole(id), ['X']);
		const moved = (await run('documents.update', inConsole(id), {
			id: other[0]!.id,
			expectedUpdatedAt: other[0]!.updatedAt,
			slug: other[0]!.slug,
			categoryId: rows[0]!.categoryId,
			tier: 'public',
			groupIds: []
		})) as Row;
		expect(moved).toMatchObject({ categoryId: rows[0]!.categoryId, position: 3 });
	});

	it('writes the order and leaves every version alone', async () => {
		const id = await person();
		const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		const [a, b, c] = rows;

		await run('documents.reorder', inConsole(id), {
			categoryId: category,
			ids: [c!.id, a!.id, b!.id]
		});

		const [a2, b2, c2] = await read(inConsole(id), [a!.id, b!.id, c!.id]);
		expect([c2!.position, a2!.position, b2!.position]).toEqual([0, 1, 2]);
		expect([a2!.updatedAt, b2!.updatedAt, c2!.updatedAt]).toEqual([
			a!.updatedAt,
			b!.updatedAt,
			c!.updatedAt
		]);
		const [event] = await events('document.reordered', category);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'document_category',
			meta: { name: 'Reports', ids: [c!.id, a!.id, b!.id] }
		});
	});

	it('refuses a list that is not exactly the category documents, and a stale expectedOrder', async () => {
		const id = await person();
		const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		const { rows: others } = await categoryOf(inConsole(id), ['X']);
		const [a, b, c] = rows.map((row) => row.id);

		for (const ids of [
			[c, a],
			[c, a, b, others[0]!.id],
			[c, a, a, b]
		]) {
			expect(
				await caught(run('documents.reorder', inConsole(id), { categoryId: category, ids })),
				JSON.stringify(ids)
			).toMatchObject({ code: 'precondition', field: 'ids' });
		}
		expect(
			await caught(
				run('documents.reorder', inConsole(id), {
					categoryId: category,
					ids: [c, b, a],
					expectedOrder: [b, a, c]
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		expect((await read(inConsole(id), [a!, b!, c!])).map((row) => row.position)).toEqual([0, 1, 2]);
		expect(await events('document.reordered', category)).toEqual([]);
		expect(
			await caught(run('documents.reorder', inConsole(id), { categoryId: randomUUID(), ids: [] }))
		).toMatchObject({ code: 'not_found' });
	});

	it('an agent reorders at once; under review, moving a published document waits, applies when confirmed, and fails when the order changed meanwhile', async () => {
		const { db, confirmPendingAction } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
			const [a, b, c] = rows.map((row) => row.id) as [string, string, string];
			await run('documents.reorder', agent, { categoryId: category, ids: [b, a, c] });
			expect(await events('document.reordered', category)).toHaveLength(1);

			await publish(inConsole(id), rows[0]!);
			await setReviewedTypes(db, ['documents']);
			const refusal = (await caught(
				run('documents.reorder', agent, { categoryId: category, ids: [c, b, a] })
			)) as { code: string; pendingActionId: string };
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			expect(await pendingDescription(refusal.pendingActionId)).toBe(
				'Reorder the documents of category \u201cReports\u201d: \u201cC\u201d, \u201cB\u201d, \u201cA\u201d'
			);
			expect(await events('document.reordered', category)).toHaveLength(1);

			expect(
				await caught(
					run('documents.reorder', agent, { categoryId: category, ids: [c, b, a, randomUUID()] })
				)
			).toMatchObject({ code: 'precondition', field: 'ids' });

			const confirmed = await confirmPendingAction(db, {
				id: refusal.pendingActionId,
				staffId: id,
				via: 'console'
			});
			expect(confirmed.outcome).toBe('confirmed');
			expect((await read(inConsole(id), [c, b, a])).map((row) => row.position)).toEqual([0, 1, 2]);
			const all = await events('document.reordered', category);
			expect(all).toHaveLength(2);
			expect(all[1]!.meta).toMatchObject({ confirmedVia: 'console', confirmedBy: id });

			const again = (await caught(
				run('documents.reorder', agent, { categoryId: category, ids: [a, b, c] })
			)) as { pendingActionId: string };
			await run('documents.reorder', inConsole(id), { categoryId: category, ids: [b, c, a] });
			const stale = await confirmPendingAction(db, {
				id: again.pendingActionId,
				staffId: id,
				via: 'console'
			});
			expect(stale.outcome).toBe('failed');
			expect(stale.error).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		} finally {
			await setReviewedTypes(db, []);
		}
	});
});

describe('documents.pin', () => {
	it('pins in order, unpins what is left out, leaves every version alone, and records each change', async () => {
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		const [a, b, c] = rows.map((row) => row.id) as [string, string, string];

		await run('documents.pin', inConsole(id), { pinned: [c, a] });
		expect(await pinsNow()).toEqual([c, a]);
		expect((await read(inConsole(id), [a, b, c])).map((row) => row.updatedAt)).toEqual(
			rows.map((row) => row.updatedAt)
		);
		expect(await events('document.pinned', c)).toHaveLength(1);
		expect((await events('document.pinned', a))[0]).toMatchObject({
			actorId: id,
			subjectType: 'document',
			meta: { slug: rows[0]!.slug, name: 'A' }
		});

		await run('documents.pin', inConsole(id), { pinned: [b, c] });
		expect(await pinsNow()).toEqual([b, c]);
		expect(await events('document.unpinned', a)).toHaveLength(1);
		const arranged = await events('document.pins_set');
		expect(arranged.at(-1)).toMatchObject({ subjectType: 'document', meta: { pinned: [b, c] } });

		const before = arranged.length;
		await run('documents.pin', inConsole(id), { pinned: [b, c] });
		expect(await events('document.pins_set')).toHaveLength(before);
	});

	it('refuses a sixth pin, an unknown or repeated document, and a stale expectedOrder', async () => {
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C', 'D', 'E', 'F']);
		const ids = rows.map((row) => row.id);

		expect(await caught(run('documents.pin', inConsole(id), { pinned: ids }))).toMatchObject({
			code: 'invalid',
			field: 'pinned'
		});
		for (const pinned of [
			[ids[0]!, randomUUID()],
			[ids[0]!, ids[0]!]
		]) {
			expect(await caught(run('documents.pin', inConsole(id), { pinned }))).toMatchObject({
				code: 'precondition',
				field: 'pinned'
			});
		}
		await run('documents.pin', inConsole(id), { pinned: [ids[0]!] });
		expect(
			await caught(run('documents.pin', inConsole(id), { pinned: [ids[1]!], expectedOrder: [] }))
		).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		expect(await pinsNow()).toEqual([ids[0]]);
	});

	it("an agent's pin waits with the whole change said, applies when confirmed, and fails when the pins changed meanwhile", async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		const [a, b, c] = rows.map((row) => row.id) as [string, string, string];
		await publish(inConsole(id), rows[0]!);
		await run('documents.pin', inConsole(id), { pinned: [c] });

		await run('documents.pin', agent, { pinned: [c] });
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toHaveLength(0);

		const refusal = (await caught(run('documents.pin', agent, { pinned: [a, b] }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		expect(await pendingDescription(refusal.pendingActionId)).toBe(
			'Pin to the home page, in this order: \u201cA\u201d, \u201cB\u201d (not published, so shown only once it is); this pins \u201cA\u201d, \u201cB\u201d (not published, so shown only once it is); this unpins \u201cC\u201d'
		);
		expect(await pinsNow()).toEqual([c]);
		await run('documents.pin', inConsole(id), { pinned: [c, a] });
		expect(
			await caught(run('documents.pin', agent, { pinned: [a, c], expectedOrder: [c, a] }))
		).toMatchObject({ code: 'confirmation_required' });
		expect(
			await caught(run('documents.pin', agent, { pinned: [a], expectedOrder: [c] }))
		).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		expect(await caught(run('documents.pin', agent, { pinned: [a, randomUUID()] }))).toMatchObject({
			code: 'precondition',
			field: 'pinned'
		});

		const stale = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(stale.outcome).toBe('failed');
		expect(stale.error).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		expect(await pinsNow()).toEqual([c, a]);

		const fresh = (await caught(run('documents.pin', agent, { pinned: [b] }))) as {
			pendingActionId: string;
		};
		const confirmed = await confirmPendingAction(db, {
			id: fresh.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		expect(await pinsNow()).toEqual([b]);
		expect((await events('document.pinned', b)).at(-1)!.meta).toMatchObject({
			confirmedVia: 'console',
			confirmedBy: id
		});
	});

	describe('the versions a waiting pin was described from', () => {
		async function waitingFor(pinned: string[], extra: Record<string, unknown> = {}) {
			const { db, confirmPendingAction } = await modules();
			const staffId = await person();
			const agent = await agentOf(staffId);
			const refusal = (await caught(run('documents.pin', agent, { pinned, ...extra }))) as {
				code: string;
				pendingActionId: string;
			};
			return {
				agent,
				refusal,
				confirm: () =>
					confirmPendingAction(db, { id: refusal.pendingActionId, staffId, via: 'console' })
			};
		}

		async function retitle(actor: Actor, id: string, title: string) {
			const [current] = await read(actor, [id]);
			await run('documents.set_translations', actor, {
				id,
				expectedUpdatedAt: current!.updatedAt,
				translations: { en: { title } }
			});
		}

		const stale = {
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedVersions', reason: 'stale' }
		};

		it('a document published or rewritten while its pin waits fails as stale, and stays unpinned', async () => {
			const actor = inConsole(await person());
			const { rows } = await categoryOf(actor, ['A', 'B']);
			const [a, b] = rows.map((row) => row.id) as [string, string];

			const publishing = await waitingFor([a]);
			expect(publishing.refusal.code).toBe('confirmation_required');
			await publish(actor, rows[0]!);
			expect(await publishing.confirm()).toMatchObject(stale);

			const rewriting = await waitingFor([b]);
			await retitle(rewriting.agent, b, 'Swapped');
			expect(await rewriting.confirm()).toMatchObject(stale);
			expect(await pinsNow()).toEqual([]);
		});

		it('a pinned draft published while a new order waits makes it stale; an edit of a shown one does not', async () => {
			const actor = inConsole(await person());
			const { rows } = await categoryOf(actor, ['Shown', 'Draft']);
			const [shown, draft] = rows.map((row) => row.id) as [string, string];
			await publish(actor, rows[0]!);
			await run('documents.pin', actor, { pinned: [shown, draft] });

			const { confirm } = await waitingFor([draft, shown]);
			await publish(actor, rows[1]!);
			expect(await confirm()).toMatchObject(stale);
			expect(await pinsNow()).toEqual([shown, draft]);

			const again = await waitingFor([draft, shown]);
			await retitle(actor, shown, 'Reworded');
			expect(await again.confirm()).toMatchObject({ outcome: 'confirmed' });
			expect(await pinsNow()).toEqual([draft, shown]);
		});

		it('one stored without versions fails and pins nothing', async () => {
			const { db, schema } = await modules();
			const { rows } = await categoryOf(inConsole(await person()), ['A']);
			const { refusal, confirm } = await waitingFor([rows[0]!.id]);
			await db
				.update(schema.pendingAction)
				.set({ input: sql`${schema.pendingAction.input} - 'expectedVersions'` })
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));

			expect(await confirm()).toMatchObject({
				outcome: 'failed',
				error: { code: 'precondition', reason: 'outdated' }
			});
			expect(await pinsNow()).toEqual([]);
		});

		it('a version the caller sends is checked at once, for an agent and in the console', async () => {
			const { db, schema } = await modules();
			const actor = inConsole(await person());
			const { rows } = await categoryOf(actor, ['A']);
			const { id, updatedAt } = rows[0]!;
			const old = { expectedVersions: [{ id, updatedAt: '2999-01-01T00:00:00.000Z' }] };

			const { agent, refusal } = await waitingFor([id], old);
			expect(refusal).toMatchObject(stale.error);
			expect(
				await db.$count(schema.pendingAction, eq(schema.pendingAction.grantId, agent.via.grantId))
			).toBe(0);
			expect(await caught(run('documents.pin', actor, { pinned: [id], ...old }))).toMatchObject(
				stale.error
			);
			await run('documents.pin', actor, { pinned: [id], expectedVersions: [{ id, updatedAt }] });
			expect(await pinsNow()).toEqual([id]);
		});
	});

	it("an agent's publish of a pinned document says that it is on the home page", async () => {
		const id = await person();
		const agent = await agentOf(id);
		const { rows } = await categoryOf(inConsole(id), ['A', 'B']);
		await run('documents.pin', inConsole(id), { pinned: [rows[0]!.id] });
		const asked = [];
		for (const row of rows) {
			const refusal = (await caught(publish(agent, row))) as { pendingActionId: string };
			asked.push(await pendingDescription(refusal.pendingActionId));
		}
		expect(asked).toEqual([
			'Publish the document \u201cA\u201d to every visitor; it was pinned to the home page when this was asked',
			'Publish the document \u201cB\u201d to every visitor'
		]);
	});

	it('a change to the pins dates the portal, and moves no version', async () => {
		const { db, schema } = await modules();
		const { portalLastUpdated } = await import('../../src/lib/server/content/last-updated');
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B']);
		const [a, b] = rows.map((row) => row.id) as [string, string];
		for (const row of rows) await publish(inConsole(id), row);
		// All in the past, so only the pins can make the date now.
		const past = new Date('2020-01-01T00:00:00Z');
		await db
			.update(schema.document)
			.set({ updatedAt: past, homeChangedAt: null })
			.where(inArray(schema.document.id, [a, b]));
		const dated = async () =>
			db
				.select({ id: schema.document.id, at: schema.document.homeChangedAt })
				.from(schema.document)
				.where(inArray(schema.document.id, [a, b]));

		const before = new Date();
		await run('documents.pin', inConsole(id), { pinned: [a] });
		expect((await dated()).find((row) => row.id === a)!.at!.getTime()).toBeGreaterThanOrEqual(
			before.getTime() - 1000
		);
		expect((await dated()).find((row) => row.id === b)!.at).toBeNull();
		const last = await portalLastUpdated(db, { locales: ['de', 'en'] });
		expect(last!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);

		await db.update(schema.document).set({ homeChangedAt: past }).where(eq(schema.document.id, a));
		const again = new Date();
		await run('documents.pin', inConsole(id), { pinned: [] });
		expect((await dated()).find((row) => row.id === a)!.at!.getTime()).toBeGreaterThanOrEqual(
			again.getTime() - 1000
		);
		const [row] = await db
			.select({ updatedAt: schema.document.updatedAt })
			.from(schema.document)
			.where(eq(schema.document.id, a));
		expect(row!.updatedAt.getTime()).toBe(past.getTime());
	});

	it('dates only the documents whose pin or place changed', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C', 'D']);
		const [a, b, c, d] = rows.map((row) => row.id) as [string, string, string, string];
		const past = new Date('2020-01-01T00:00:00Z');
		const datedBy = async (pinned: string[]) => {
			await db
				.update(schema.document)
				.set({ homeChangedAt: past })
				.where(inArray(schema.document.id, [a, b, c, d]));
			await run('documents.pin', inConsole(id), { pinned });
			const now = await db
				.select({ id: schema.document.id, at: schema.document.homeChangedAt })
				.from(schema.document)
				.where(inArray(schema.document.id, [a, b, c, d]));
			return now
				.filter((row) => row.at!.getTime() !== past.getTime())
				.map((row) => row.id)
				.sort();
		};

		await run('documents.pin', inConsole(id), { pinned: [a, b, c] });
		expect(await datedBy([a, b, c, d])).toEqual([d]);
		expect(await datedBy([a, b, d, c])).toEqual([c, d].sort());
		expect(await datedBy([a, d, c])).toEqual([b, c, d].sort());

		// The deleted pin leaves a gap in the stored numbers; closing it moves nobody's place.
		await run('documents.delete', inConsole(id), { id: a });
		expect(await datedBy([d, c, b])).toEqual([b]);
		expect(await pinsNow()).toEqual([d, c, b]);
	});

	it("an agent's pin of a published document readable in no language says it is not shown", async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { category } = await categoryOf(inConsole(id), []);
		const [untitled] = await db
			.insert(schema.document)
			.values({
				slug: `untitled-${randomUUID().slice(0, 8)}`,
				categoryId: category,
				status: 'published'
			})
			.returning({ id: schema.document.id, slug: schema.document.slug });
		const refusal = (await caught(run('documents.pin', agent, { pinned: [untitled!.id] }))) as {
			pendingActionId: string;
		};
		expect(await pendingDescription(refusal.pendingActionId)).toBe(
			`Pin to the home page, in this order: ${untitled!.slug} (published but readable in no language yet, and not shown until it is); this pins ${untitled!.slug} (published but readable in no language yet, and not shown until it is)`
		);
	});

	it('a deleted pinned document frees its place', async () => {
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B']);
		const [a, b] = rows.map((row) => row.id) as [string, string];
		await run('documents.pin', inConsole(id), { pinned: [a, b] });
		await run('documents.delete', inConsole(id), { id: a });
		expect(await pinsNow()).toEqual([b]);
	});
});

describe('the home page', () => {
	it('shows the pinned documents the documents page lists, in pin order', async () => {
		const { db } = await modules();
		const { homeDocuments, listPortalDocuments } =
			await import('../../src/lib/server/content/documents');
		const id = await person();
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C', 'D']);
		const [a, b, c, d] = rows;
		for (const row of [a!, b!, d!]) await publish(inConsole(id), row);
		await run('documents.pin', inConsole(id), { pinned: [d!.id, c!.id, a!.id] });

		const opts = { locale: 'en', defaultLocale: 'de' };
		const home = await homeDocuments(db, await listPortalDocuments(db, opts));
		expect(home.map((doc) => doc.id)).toEqual([d!.id, a!.id]);
	});
});

// Rolled back, on temporary copies: a temporary table comes first on the search path.
describe('the migration that pinned the home page', () => {
	it('pins the first five listed documents in the documents page order', async () => {
		const { db, schema } = await modules();
		const migration = await readFile('drizzle/0060_document_pin.sql', 'utf8');
		const pinStep = migration.split('--> statement-breakpoint').at(-1)!;
		const rollback = new Error('rollback');
		let seen: { slug: string; pin: number | null }[] = [];

		await expect(
			db.transaction(async (tx) => {
				for (const table of [
					'document',
					'document_category',
					'document_translation',
					'document_category_translation'
				]) {
					await tx.execute(
						sql.raw(
							`CREATE TEMPORARY TABLE "${table}" (LIKE "public"."${table}" INCLUDING ALL) ON COMMIT DROP`
						)
					);
				}
				const category = async (slug: string, position: number, named = true) => {
					const [row] = await tx
						.insert(schema.documentCategory)
						.values({ slug, position })
						.returning({ id: schema.documentCategory.id });
					if (named) {
						await tx
							.insert(schema.documentCategoryTranslation)
							.values({ categoryId: row!.id, locale: 'en', name: slug });
					}
					return row!.id;
				};
				const first = await category('first', 0);
				const second = await category('second', 1);
				const unnamed = await category('unnamed', -1, false);
				const doc = async (
					slug: string,
					categoryId: string,
					position: number,
					status = 'published',
					titled = true,
					tier = 'public'
				) => {
					const [row] = await tx
						.insert(schema.document)
						.values({ slug, categoryId, position, status, tier })
						.returning({ id: schema.document.id });
					if (titled) {
						await tx
							.insert(schema.documentTranslation)
							.values({ documentId: row!.id, locale: 'fr', title: slug });
					}
				};
				await doc('s1', second, 0);
				await doc('f2', first, 1);
				await doc('f1b', first, 0);
				await doc('f1a', first, 0);
				await doc('draft', first, 0, 'draft');
				await doc('untitled', first, 0, 'published', false);
				await doc('in-unnamed', unnamed, 0);
				await doc('s2', second, 1);
				await doc('s3', second, 2);

				await tx.execute(sql.raw(pinStep));
				seen = (
					await tx
						.select({ slug: schema.document.slug, pin: schema.document.pinPosition })
						.from(schema.document)
				).sort((x, y) => x.slug.localeCompare(y.slug));
				throw rollback;
			})
		).rejects.toBe(rollback);

		const pins = seen
			.filter((row) => row.pin !== null)
			.sort((x, y) => x.pin! - y.pin!)
			.map((row) => row.slug);
		expect(pins).toEqual(['f1a', 'f1b', 'f2', 's1', 's2']);
		expect(seen.filter((row) => row.pin === null).map((row) => row.slug)).toEqual([
			'draft',
			'in-unnamed',
			's3',
			'untitled'
		]);
	});
});
