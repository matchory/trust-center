import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { seedStaff } from '../setup/fixtures';

/**
 * `documents.pin` locks every document in id order; `documents.reorder` locks
 * its category, then the category's documents in id order; a document's
 * delete locks the posture statements and certifications linking it, then
 * the document (`lockDocumentForDelete`). Taken in one order, none of them can
 * hold a row another waits for while it waits for one that other holds.
 *
 * A third connection holds one document's row, as an edit in flight does, so
 * the first write stops at it; the second starts while it waits, and the hold
 * is released once both are waiting. Each write then completes or is refused
 * as an operation refuses; none is a deadlock.
 */

let one: Db;
let closeOne: () => Promise<void>;
let two: Db;
let closeTwo: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let three: Db;
let closeThree: () => Promise<void>;
let staffId: string;
const APPLICATION = `pin-lock-${crypto.randomUUID().slice(0, 8)}`;
const categories: string[] = [];
const statements: string[] = [];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'pin-lock-'))
	});
	// Tagged, so `waiting` counts this file's backends only.
	const url = new URL(process.env.TEST_DATABASE_URL!);
	url.searchParams.set('application_name', APPLICATION);
	({ db: one, close: closeOne } = createDb(url.href));
	({ db: two, close: closeTwo } = createDb(url.href));
	({ db: three, close: closeThree } = createDb(url.href));
	({ db: holder, close: closeHolder } = createDb(url.href));
	staffId = await seedStaff(one);
});

afterAll(async () => {
	const { document, documentCategory, postureStatement, staffUser } =
		await import('../../src/lib/server/db/schema');
	// Only this file's documents: they are the ones in its categories.
	if (categories.length > 0) {
		await one
			.update(document)
			.set({ pinPosition: null })
			.where(inArray(document.categoryId, categories));
	}
	if (statements.length > 0) {
		await one.delete(postureStatement).where(inArray(postureStatement.id, statements));
	}
	if (categories.length > 0) {
		await one.delete(documentCategory).where(inArray(documentCategory.id, categories));
	}
	await one.delete(staffUser).where(inArray(staffUser.id, [staffId]));
	await closeHolder();
	await closeThree();
	await closeTwo();
	await closeOne();
});

async function ops() {
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const actor = { kind: 'staff' as const, staffId, via: { kind: 'console' as const } };
	return (db: Db, name: string, input: unknown) =>
		runOperation(getOperation(name)!, actor, input, { db, locale: 'en' });
}

/** A category with three documents, in the order created. */
async function threeDocuments() {
	const { createCategory, createDocument } = await import('../../src/lib/server/content/documents');
	const categoryId = await createCategory(one, {
		slug: `lock-${crypto.randomUUID()}`,
		position: 0
	});
	categories.push(categoryId);
	const ids: string[] = [];
	for (let n = 0; n < 3; n++) {
		ids.push(await createDocument(one, { slug: `lock-${crypto.randomUUID()}`, categoryId }));
	}
	return { categoryId, ids };
}

async function waiting(): Promise<number> {
	const rows = await one.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock' AND application_name = ${APPLICATION}`);
	return Number(rows[0]?.n ?? 0);
}

async function until(count: number) {
	const deadline = Date.now() + 5_000;
	while ((await waiting()) < count) {
		if (Date.now() > deadline) throw new Error(`fewer than ${count} writes ever waited`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/**
 * Runs each write in turn, each started once the ones before it wait, while
 * `held`'s document row is locked on another connection; releases it once all
 * of them wait.
 */
const noop = () => {};

async function interleaved(
	held: string,
	...writes: (() => Promise<unknown>)[]
): Promise<PromiseSettledResult<unknown>[]> {
	const { document } = await import('../../src/lib/server/db/schema');
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	let locked!: () => void;
	const isLocked = new Promise<void>((resolve) => (locked = resolve));
	const hold = holder.transaction(async (tx) => {
		await tx.select({ id: document.id }).from(document).where(eq(document.id, held)).for('update');
		locked();
		await released;
	});
	await isLocked;
	const started: Promise<unknown>[] = [];
	try {
		for (const [index, write] of writes.entries()) {
			const running = write();
			started.push(running);
			// It waits, or it does not have to: a write the lock order lets
			// through finishes instead, which is what the fix is for.
			await Promise.race([until(index + 1), running.then(noop, noop)]);
		}
	} finally {
		release();
		await hold;
	}
	return Promise.allSettled(started);
}

function deadlocked(reason: unknown): boolean {
	for (let error = reason as { code?: string; cause?: unknown } | undefined; error;) {
		if (error.code === '40P01') return true;
		error = error.cause as typeof error;
	}
	return false;
}

function expectNoDeadlock(results: PromiseSettledResult<unknown>[]) {
	for (const result of results) {
		if (result.status === 'rejected') {
			expect(deadlocked(result.reason), String(result.reason)).toBe(false);
			expect(result.reason).toMatchObject({ name: 'OpError' });
		}
	}
}

it('a reorder of a category and a pin at once never deadlock', async () => {
	const run = await ops();
	for (let round = 0; round < 5; round++) {
		const { categoryId, ids } = await threeDocuments();
		const results = await interleaved(
			ids[1]!,
			() => run(one, 'documents.reorder', { categoryId, ids: [...ids].reverse() }),
			() => run(two, 'documents.pin', { pinned: [ids[2]!, ids[0]!] })
		);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
	}
});

// The delete takes the statements linking its document first, then the
// document; the pin takes documents only, without a key lock, so a statement
// writer's foreign-key check on the document is never held up by it.
it('a document delete and a pin at once never deadlock', async () => {
	const run = await ops();
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	const { createPosture } = await import('../../src/lib/server/content/posture');
	for (let round = 0; round < 5; round++) {
		const { ids } = await threeDocuments();
		// The pin locks in id order and stops at the held row: the doomed one
		// comes first, so the pin holds it when the delete asks for it.
		const [doomed, other, held] = [...ids].sort() as [string, string, string];
		for (let n = 0; n < 2; n++) {
			const statement = await createPosture(one, { slug: `lock-${crypto.randomUUID()}` });
			statements.push(statement);
			await one
				.update(postureStatement)
				.set({ linkKind: 'document', linkDocumentId: doomed })
				.where(eq(postureStatement.id, statement));
		}
		const results = await interleaved(
			held,
			() => run(one, 'documents.pin', { pinned: [other, held] }),
			() => run(two, 'documents.delete', { id: doomed })
		);
		expectNoDeadlock(results);
	}
});

// The cycle a reorder that took its category before its documents closed: a
// document moved into the category holds itself and waits on the category's
// key-share lock; the reorder held the category and waited on a document the
// pin held; the pin waited on the moved document. The pin is stopped by a row
// between the two (held), so it holds the reorder's document when the
// reorder asks, and reaches the moved one only after the move has asked for
// the category.
it('a document moved into a category, a reorder of it and a pin at once never deadlock', async () => {
	const run = await ops();
	const { createCategory, createDocument, getDocumentForAdmin } =
		await import('../../src/lib/server/content/documents');
	const { document } = await import('../../src/lib/server/db/schema');
	for (let round = 0; round < 5; round++) {
		const from = await createCategory(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 });
		const into = await createCategory(one, { slug: `lock-${crypto.randomUUID()}`, position: 0 });
		categories.push(from, into);
		const ids: string[] = [];
		for (let n = 0; n < 3; n++) {
			ids.push(
				await createDocument(one, { slug: `lock-${crypto.randomUUID()}`, categoryId: from })
			);
		}
		const [member, held, moved] = [...ids].sort() as [string, string, string];
		await one.update(document).set({ categoryId: into }).where(eq(document.id, member));
		const doc = (await getDocumentForAdmin(one, moved))!;
		const results = await interleaved(
			held,
			() => run(one, 'documents.pin', { pinned: [member, moved] }),
			() => run(two, 'documents.reorder', { categoryId: into, ids: [member] }),
			() =>
				run(three, 'documents.update', {
					id: moved,
					expectedUpdatedAt: doc.updatedAt.toISOString(),
					slug: doc.slug,
					categoryId: into,
					tier: doc.tier,
					groupIds: []
				})
		);
		expectNoDeadlock(results);
	}
});
