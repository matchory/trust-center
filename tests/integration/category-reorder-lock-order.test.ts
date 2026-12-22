import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { seedStaff } from '../setup/fixtures';

/**
 * A reorder of the categories (or control groups) locks every category row in
 * id order, `no key update`. The reorders of what a category holds lock the
 * category too: `controls.reorder` and `answers.reorder` take their parent's
 * row and then its members, `documents.reorder` its documents and then the
 * category. And an item moved into a category holds itself while it checks
 * its foreign key with a key-share lock on the category.
 *
 * The cycle this file holds shut: the category reorder holds category LOW and
 * waits for HIGH, which the members' reorder holds while it waits for an item
 * that a third transaction holds while it moves that item into LOW. Were the
 * category reorder's lock `update`, the move's key-share would wait for it,
 * and the three would wait in a ring (40P01). `no key update` leaves the
 * key-share free, so the move commits and the other two follow.
 */

let one: Db;
let closeOne: () => Promise<void>;
let two: Db;
let closeTwo: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let staffId: string;
const APPLICATION = `category-lock-${crypto.randomUUID().slice(0, 8)}`;
const cleanup: (() => Promise<unknown>)[] = [];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'category-lock-'))
	});
	// Tagged, so `waiting` counts this file's backends only.
	const url = new URL(process.env.TEST_DATABASE_URL!);
	url.searchParams.set('application_name', APPLICATION);
	({ db: one, close: closeOne } = createDb(url.href));
	({ db: two, close: closeTwo } = createDb(url.href));
	({ db: holder, close: closeHolder } = createDb(url.href));
	staffId = await seedStaff(one);
});

afterAll(async () => {
	const { staffUser } = await import('../../src/lib/server/db/schema');
	// Items first, then their categories, in the order they were made.
	for (const remove of cleanup.reverse()) await remove();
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

async function waiting(): Promise<number> {
	const rows = await one.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock' AND application_name = ${APPLICATION}`);
	return Number(rows[0]?.n ?? 0);
}

async function until(count: number, running: Promise<unknown>) {
	const deadline = Date.now() + 5_000;
	let settled = false;
	void running.then(
		() => (settled = true),
		() => (settled = true)
	);
	// A write the lock order lets through finishes instead of waiting.
	while (!settled && (await waiting()) < count) {
		if (Date.now() > deadline) throw new Error(`fewer than ${count} writes ever waited`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

function deadlocked(reason: unknown): boolean {
	for (let error = reason as { code?: string; cause?: unknown } | undefined; error;) {
		if (error.code === '40P01') return true;
		error = error.cause as typeof error;
	}
	return false;
}

type Schema = typeof import('../../src/lib/server/db/schema');

/** Each kind: its operations, and how one of its items is made and moved. */
const KINDS = [
	{
		plural: 'control_groups',
		members: 'controls.reorder',
		parentField: 'groupId',
		item: (schema: Schema) => ({ table: schema.control, parent: schema.control.groupId }),
		values: (parent: string) => ({ groupId: parent })
	},
	{
		plural: 'answer_categories',
		members: 'answers.reorder',
		parentField: 'categoryId',
		item: (schema: Schema) => ({ table: schema.answer, parent: schema.answer.categoryId }),
		values: (parent: string) => ({ categoryId: parent })
	},
	{
		plural: 'document_categories',
		members: 'documents.reorder',
		parentField: 'categoryId',
		item: (schema: Schema) => ({ table: schema.document, parent: schema.document.categoryId }),
		values: (parent: string) => ({ categoryId: parent, tier: 'public' })
	}
] as const;

it.each(KINDS)(
	'reordering $plural, $members and an item moved between the two never deadlock',
	async (kind) => {
		const run = await ops();
		const schema = await import('../../src/lib/server/db/schema');
		const { table } = kind.item(schema);

		for (let round = 0; round < 3; round++) {
			const made: string[] = [];
			for (let n = 0; n < 2; n++) {
				const row = (await run(one, `${kind.plural}.create`, {
					translations: { de: { name: `Sperre ${crypto.randomUUID().slice(0, 8)}` } }
				})) as { id: string };
				made.push(row.id);
				cleanup.push(() => run(one, `${kind.plural}.delete`, { id: row.id }));
			}
			// The reorder takes LOW, then waits at HIGH.
			const [low, high] = made.sort() as [string, string];
			const [item] = await one
				.insert(table)
				.values({ slug: `lock-${crypto.randomUUID()}`, ...kind.values(high) } as never)
				.returning({ id: table.id });
			cleanup.push(() => one.delete(table).where(eq(table.id, item!.id)));
			const all = ((await run(one, `${kind.plural}.list`, {})) as { id: string }[]).map(
				(row) => row.id
			);

			let go!: () => void;
			const released = new Promise<void>((resolve) => (go = resolve));
			let locked!: () => void;
			const isLocked = new Promise<void>((resolve) => (locked = resolve));
			// The item's own writer: it holds the item, then moves it into LOW.
			const move = holder.transaction(async (tx) => {
				await tx.select({ id: table.id }).from(table).where(eq(table.id, item!.id)).for('update');
				locked();
				await released;
				await tx
					.update(table)
					.set({ [kind.parentField]: low } as never)
					.where(eq(table.id, item!.id));
			});
			await isLocked;

			const members = run(one, kind.members, { [kind.parentField]: high, ids: [item!.id] });
			await until(1, members);
			const categories = run(two, `${kind.plural}.reorder`, { ids: [...all].reverse() });
			await until(2, categories);
			go();

			const results = await Promise.allSettled([move, members, categories]);
			for (const result of results) {
				if (result.status === 'rejected') {
					expect(deadlocked(result.reason), String(result.reason)).toBe(false);
					// The members' reorder may find its item gone, which it refuses.
					expect(result.reason).toMatchObject({ name: 'OpError' });
				}
			}
			expect(results[0]!.status).toBe('fulfilled');
			expect(results[2]!.status).toBe('fulfilled');
		}
	}
);
