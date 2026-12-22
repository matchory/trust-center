import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { seedStaff } from '../setup/fixtures';

/**
 * Every posture write that changes what the home page shows (a publish, a
 * withdrawal, a reorder, the delete of a published statement) takes every
 * statement's lock, in id order, before its own. A withdrawal used to lock its
 * own row and then date the rest of the home page with one UPDATE, which
 * meets the shown rows in whatever order it reads them: two withdrawals, or a
 * withdrawal and a reorder, then waited on each other's rows (40P01).
 *
 * A third connection holds one shown statement's row, as a text edit in
 * flight does, so the first write stops after taking what it takes first; the
 * second starts while it waits, and the hold is released only once both are
 * waiting. That is the interleaving that deadlocked. Each write then either
 * completes or is refused as an operation refuses; none is a deadlock.
 */

let one: Db;
let closeOne: () => Promise<void>;
let two: Db;
let closeTwo: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let staffId: string;
const APPLICATION = `posture-lock-${crypto.randomUUID().slice(0, 8)}`;
const categories: string[] = [];
const ids: string[] = [];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'posture-lock-'))
	});
	// Tagged, so `waiting` counts this file's backends only: a file running
	// beside it cannot make `until` return early.
	const url = new URL(process.env.TEST_DATABASE_URL!);
	url.searchParams.set('application_name', APPLICATION);
	({ db: one, close: closeOne } = createDb(url.href));
	({ db: two, close: closeTwo } = createDb(url.href));
	({ db: holder, close: closeHolder } = createDb(url.href));
	staffId = await seedStaff(one);
});

afterAll(async () => {
	const { documentCategory, postureStatement, staffUser } =
		await import('../../src/lib/server/db/schema');
	if (ids.length > 0) await one.delete(postureStatement).where(inArray(postureStatement.id, ids));
	// A category's documents go with it; none is left that a statement links.
	if (categories.length > 0) {
		await one.delete(documentCategory).where(inArray(documentCategory.id, categories));
	}
	await one.delete(staffUser).where(inArray(staffUser.id, [staffId]));
	await closeHolder();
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

/** Three statements on the home page, as a console publish leaves them. */
async function threeShown() {
	const { createPosture, setPostureTranslation, updatePosture } =
		await import('../../src/lib/server/content/posture');
	const made: string[] = [];
	for (const n of [1, 2, 3]) {
		const id = await createPosture(one, { slug: `lock-${crypto.randomUUID()}` });
		await setPostureTranslation(one, id, 'de', { label: `L${n}`, statement: `S${n}` });
		await updatePosture(one, id, { published: true, last: true });
		made.push(id);
	}
	ids.push(...made);
	return made;
}

async function rowsOf(list: string[]) {
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	return one
		.select({ id: postureStatement.id, updatedAt: postureStatement.updatedAt })
		.from(postureStatement)
		.where(inArray(postureStatement.id, list));
}

async function arrangement() {
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	const all = await one
		.select({ id: postureStatement.id, published: postureStatement.published })
		.from(postureStatement)
		.orderBy(asc(postureStatement.position), asc(postureStatement.slug));
	return {
		shown: all.filter((row) => row.published).map((row) => row.id),
		hidden: all.filter((row) => !row.published).map((row) => row.id)
	};
}

/** This file's backends waiting on a lock. */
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
 * Runs `first`, then `second`, while `held`'s row is locked on a third
 * connection; releases it once both wait. The first gets as far as its lock
 * order lets it before `held`; with the old order, a withdrawal then held its
 * own row and waited for the rest, and the second took a row the first needed.
 */
async function interleaved(
	held: string,
	first: () => Promise<unknown>,
	second: () => Promise<unknown>
): Promise<PromiseSettledResult<unknown>[]> {
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	let locked!: () => void;
	const isLocked = new Promise<void>((resolve) => (locked = resolve));
	const hold = holder.transaction(async (tx) => {
		await tx
			.select({ id: postureStatement.id })
			.from(postureStatement)
			.where(eq(postureStatement.id, held))
			.for('update');
		locked();
		await released;
	});
	await isLocked;
	const results: Promise<PromiseSettledResult<unknown>[]>[] = [];
	try {
		const a = first();
		await until(1);
		const b = second();
		await until(2);
		results.push(Promise.allSettled([a, b]));
	} finally {
		release();
		await hold;
	}
	return results[0]!;
}

/** Postgres's deadlock code, wherever the driver wrapped it. */
function deadlocked(reason: unknown): boolean {
	for (let error = reason as { code?: string; cause?: unknown } | undefined; error;) {
		if (error.code === '40P01') return true;
		error = error.cause as typeof error;
	}
	return false;
}

/** Both settled: each completed, or was refused as an operation refuses; none deadlocked. */
function expectNoDeadlock(results: PromiseSettledResult<unknown>[]) {
	for (const result of results) {
		if (result.status === 'rejected') {
			expect(deadlocked(result.reason), String(result.reason)).toBe(false);
			expect(result.reason).toMatchObject({ name: 'OpError' });
		}
	}
}

async function withdrawInput(id: string) {
	const [row] = await rowsOf([id]);
	return {
		id,
		expectedUpdatedAt: row!.updatedAt.toISOString(),
		slug: (await import('../../src/lib/server/content/posture').then((m) =>
			m.getPostureForAdmin(one, id)
		))!.slug,
		status: 'none',
		linkKind: 'none',
		linkDocumentId: null,
		linkSection: null,
		linkUrl: null,
		published: false
	};
}

async function unpublish(list: string[]) {
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	await one
		.update(postureStatement)
		.set({ published: false })
		.where(inArray(postureStatement.id, list));
}

it('two withdrawals at once never deadlock', async () => {
	const run = await ops();
	for (let round = 0; round < 5; round++) {
		const [a, b, c] = await threeShown();
		const [first, second] = [await withdrawInput(a!), await withdrawInput(b!)];
		const results = await interleaved(
			c!,
			() => run(one, 'posture.update', first),
			() => run(two, 'posture.update', second)
		);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
		await unpublish([a!, b!, c!]);
	}
});

it('a withdrawal and a reorder at once never deadlock', async () => {
	const run = await ops();
	for (let round = 0; round < 5; round++) {
		const [a, b, c] = await threeShown();
		const now = await arrangement();
		// The reorder moves c to the front of the home page.
		const shown = [c!, ...now.shown.filter((id) => id !== c)];
		const first = await withdrawInput(a!);
		const results = await interleaved(
			b!,
			() => run(one, 'posture.update', first),
			() => run(two, 'posture.reorder', { shown, hidden: now.hidden })
		);
		expectNoDeadlock(results);
		await unpublish([a!, b!, c!]);
	}
});

it('a delete of a published statement and a withdrawal at once never deadlock', async () => {
	const run = await ops();
	for (let round = 0; round < 5; round++) {
		const [a, b, c] = await threeShown();
		const second = await withdrawInput(b!);
		const results = await interleaved(
			c!,
			() => run(one, 'posture.delete', { id: a! }),
			() => run(two, 'posture.update', second)
		);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
		await unpublish([b!, c!]);
	}
});

// The interleaving the old order deadlocked on: a withdrawal of a holds a and
// dates the shown rows; b is held, so it waits there, and a second withdrawal
// takes c, which the first still needs. Whether the first met c before b
// depends on the heap's order, so under the old locking this reproduces only
// in the rounds where it does; the case stays as the guard either way.
it('two withdrawals around a held row never deadlock', async () => {
	const run = await ops();
	for (let round = 0; round < 5; round++) {
		const [a, b, c] = await threeShown();
		const [first, second] = [await withdrawInput(a!), await withdrawInput(c!)];
		const results = await interleaved(
			b!,
			() => run(one, 'posture.update', first),
			() => run(two, 'posture.update', second)
		);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
		await unpublish([a!, b!, c!]);
	}
});

// A document's delete sets every statement that links it to no link
// (`set null`). It takes those statements in id order before its own row
// (`lockDocumentForDelete`), as a reorder takes every statement; the cascade's
// own scan order could cycle with the reorder's.
it('a document delete and a reorder at once never deadlock', async () => {
	const run = await ops();
	const { createCategory, createDocument } = await import('../../src/lib/server/content/documents');
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	const categoryId = await createCategory(one, {
		slug: `lock-${crypto.randomUUID()}`,
		position: 0
	});
	categories.push(categoryId);
	for (let round = 0; round < 5; round++) {
		const documentId = await createDocument(one, {
			slug: `lock-${crypto.randomUUID()}`,
			categoryId
		});
		const linked = await threeShown();
		await one
			.update(postureStatement)
			.set({ linkKind: 'document', linkDocumentId: documentId })
			.where(inArray(postureStatement.id, linked));
		const now = await arrangement();
		const shown = [...now.shown].reverse();
		const results = await interleaved(
			linked[1]!,
			() => run(one, 'posture.reorder', { shown, hidden: now.hidden }),
			() => run(two, 'documents.delete', { id: documentId })
		);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
		await unpublish(linked);
	}
});

// The link the delete could not have locked: written by a transaction that is
// still open when the delete reads the document's links, and committed while it
// waits for the document. The reorder then waits for a statement the delete
// holds and holds, by then, the newly linked one the cascade needs.
it('a link added while a document delete waits does not deadlock it with a reorder', async () => {
	const run = await ops();
	const { createCategory, createDocument } = await import('../../src/lib/server/content/documents');
	const { postureStatement } = await import('../../src/lib/server/db/schema');
	const categoryId = await createCategory(one, {
		slug: `lock-${crypto.randomUUID()}`,
		position: 0
	});
	categories.push(categoryId);
	for (let round = 0; round < 3; round++) {
		const documentId = await createDocument(one, {
			slug: `lock-${crypto.randomUUID()}`,
			categoryId
		});
		const made = await threeShown();
		const [, added, linked] = [...made].sort() as [string, string, string];
		const link = { linkKind: 'document' as const, linkDocumentId: documentId };
		await one.update(postureStatement).set(link).where(eq(postureStatement.id, linked));
		const now = await arrangement();

		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let written!: () => void;
		const isWritten = new Promise<void>((resolve) => (written = resolve));
		const linking = holder.transaction(async (tx) => {
			await tx.update(postureStatement).set(link).where(eq(postureStatement.id, added));
			written();
			await released;
		});
		await isWritten;
		const started: Promise<unknown>[] = [];
		try {
			started.push(run(two, 'documents.delete', { id: documentId }));
			await until(1);
			started.push(
				run(one, 'posture.reorder', { shown: [...now.shown].reverse(), hidden: now.hidden })
			);
			await until(2);
		} finally {
			release();
			await linking;
		}
		const results = await Promise.allSettled(started);
		expectNoDeadlock(results);
		expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
		const left = await one
			.select({ link: postureStatement.linkDocumentId })
			.from(postureStatement)
			.where(inArray(postureStatement.id, made));
		expect(left.map((row) => row.link)).toEqual([null, null, null]);
		await unpublish(made);
	}
});
