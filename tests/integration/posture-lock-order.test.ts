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
	const url = process.env.TEST_DATABASE_URL!;
	({ db: one, close: closeOne } = createDb(url));
	({ db: two, close: closeTwo } = createDb(url));
	({ db: holder, close: closeHolder } = createDb(url));
	staffId = await seedStaff(one);
});

afterAll(async () => {
	const { postureStatement, staffUser } = await import('../../src/lib/server/db/schema');
	if (ids.length > 0) await one.delete(postureStatement).where(inArray(postureStatement.id, ids));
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

/** Backends waiting on a lock in a statement on `posture_statement`. */
async function waiting(): Promise<number> {
	const rows = await one.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock'
		  AND query ILIKE '%"posture_statement"%'`);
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
