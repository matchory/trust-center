import { randomBytes } from 'node:crypto';
import { isHttpError } from '@sveltejs/kit';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import {
	ActivityIdsUnfit,
	activityIdsFit,
	CursorSuperseded,
	decodeCursor,
	encodeCursor,
	readActivity
} from '../../src/lib/server/api/activity';
import {
	LOCK_TIMEOUT_SECONDS,
	REBUILT_ACTION,
	rebuildActivityIds
} from '../../tools/activity-ids.js';
import { rejectionCause } from '../helpers/db';
import { awaitHorizon } from '../helpers/horizon';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The operator's rebuild after a restore or a move (docs/self-hosting.md §6),
 * against the failure it exists for: stored ids from a server that had counted
 * further than this one, which hide the whole ledger from `/api/v1/activity`.
 *
 * **In a database of its own**, created here and dropped at the end. A restore
 * is simulated by moving stored ids past the table's guard, and one id above
 * the server's count is enough for the reader to refuse the whole ledger: in
 * the database the suite shares, a worker killed between the move and the
 * rebuild would leave every later file unable to read the activity log. Only
 * the transaction counter is shared with the other files, and nothing here
 * changes it.
 */
let admin: postgres.Sql;
let name: string;
let url: string;
let db: Db;
let close: () => Promise<void>;
let client: postgres.Sql;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `activity_rebuild_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);

	const target = new URL(shared);
	target.pathname = `/${name}`;
	url = target.toString();

	({ db, close } = createDb(url));
	await migrate(db, { migrationsFolder: './drizzle' });
	client = postgres(url, { max: 1, onnotice: () => {} });

	// For the route, whose `getDb()` reads the environment on first call: this
	// file's database, so the route is asked about the ids this file breaks.
	// The file runs in its own fork, so owning `process.env` affects no other.
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

afterAll(async () => {
	await client.end();
	await close();
	await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	await admin.end();
});

/**
 * A handle that has not been asked whether the ids fit. `activityIdsFit`
 * remembers a yes per handle, as the application's one handle should; a case
 * that breaks the ids afterwards needs one that has no answer yet.
 */
async function freshly<T>(run: (fresh: Db) => Promise<T>): Promise<T> {
	const handle = createDb(url);
	try {
		return await run(handle.db);
	} finally {
		await handle.close();
	}
}

/** Rewrites the stored ids as a restore from a server `ahead` transactions further on would leave them. */
async function restoreFromAheadServer(ahead: bigint): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.execute(sql`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_write`);
		await tx.execute(sql`UPDATE audit_event_xid SET xid = xid + ${ahead}`);
		await tx.execute(sql`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_write`);
	});
}

async function storedIds(): Promise<string[]> {
	const rows = (await db.execute(sql`
		SELECT xid::text || ':' || seq::text AS id FROM audit_event_xid ORDER BY audit_event_xid.seq
	`)) as unknown as { id: string }[];
	return rows.map((row) => row.id);
}

async function storedGeneration(): Promise<string | null> {
	const rows = (await db.execute(
		sql`SELECT generation::text AS generation FROM audit_event_xid_generation`
	)) as unknown as { generation: string }[];
	return rows[0]?.generation ?? null;
}

async function rebuiltEvents(): Promise<{ seq: string; actorType: string; meta: unknown }[]> {
	return (await db.execute(sql`
		SELECT seq::text AS seq, actor_type AS "actorType", meta FROM audit_event
		WHERE action = ${REBUILT_ACTION} ORDER BY audit_event.seq
	`)) as unknown as { seq: string; actorType: string; meta: unknown }[];
}

/** Every `seq` a fresh consumer reads, paging from no cursor until a page is empty. */
async function readEverything(): Promise<{ seqs: string[]; cursor: string | null }> {
	const seqs: string[] = [];
	let cursor: string | null = null;
	for (;;) {
		const page = await readActivity(db, { cursor: decodeCursor(cursor), limit: 500 });
		if (page.events.length === 0) return { seqs, cursor };
		seqs.push(...page.events.map((event) => event.seq));
		cursor = page.cursor;
	}
}

async function ledger(): Promise<string[]> {
	const rows = (await db.execute(sql`
		SELECT seq::text AS seq FROM audit_event ORDER BY audit_event.seq
	`)) as unknown as { seq: string }[];
	return rows.map((row) => row.seq);
}

async function record(action: string): Promise<void> {
	await recordEvent(db, { action, actor: { type: 'system', id: null } });
}

// In file order, so a shuffled run keeps it: the first case needs a database no
// rebuild has touched, and every later case, in either suite, rebuilds.
describe('activity ids', { shuffle: false }, () => {
	describe('rebuildActivityIds', () => {
		it('lets a cursor without a generation resume until the first rebuild, and never after', async () => {
			const marker = `legacy-${crypto.randomUUID()}`;
			await record(`${marker}.first`);
			await record(`${marker}.second`);
			await awaitHorizon(db);

			// The premise: no rebuild has happened, so this is generation zero.
			expect(await storedGeneration()).toBeNull();
			const first = await readActivity(db, { cursor: null, action: marker, limit: 1 });
			const position = decodeCursor(first.cursor)!;
			// The two values a consumer holds from before cursors carried a third.
			const legacy = Buffer.from(`${position.xid}:${position.seq}`).toString('base64url');

			const resumed = await readActivity(db, { cursor: decodeCursor(legacy), action: marker });
			expect(resumed.events.map((event) => event.action)).toEqual([`${marker}.second`]);

			expect(await rebuildActivityIds(client, { force: true })).toMatchObject({
				status: 'rebuilt'
			});
			await awaitHorizon(db);

			await expect(readActivity(db, { cursor: decodeCursor(legacy) })).rejects.toThrow(
				CursorSuperseded
			);
		});

		it('refuses to serve a ledger restored from a server further on, until it is rebuilt', async () => {
			const marker = `restored-${crypto.randomUUID()}`;
			// Three transactions, so the restored ids are three distinct numbers.
			for (let index = 0; index < 3; index++) await record(marker);
			await awaitHorizon(db);
			expect((await readActivity(db, { cursor: null, action: marker })).events).toHaveLength(3);

			await restoreFromAheadServer(1n << 40n);
			await awaitHorizon(db);

			// Every restored event sits above the horizon. Served, this would be an
			// empty page and a 200; the reader says what is wrong instead.
			await freshly(async (fresh) => {
				expect(await activityIdsFit(fresh)).toBe(false);
				await expect(readActivity(fresh, { cursor: null, limit: 500 })).rejects.toThrow(
					ActivityIdsUnfit
				);

				expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
				await awaitHorizon(db);

				// The same handle: a refusal is not remembered, so the rebuild is
				// noticed without a restart.
				const page = await readActivity(fresh, { cursor: null, action: marker });
				expect(page.events).toHaveLength(3);
			});

			const { seqs } = await readEverything();
			expect(seqs).toEqual(await ledger());
		});

		it('gives an event written after the rebuild a place after every rebuilt one', async () => {
			await restoreFromAheadServer(1n << 40n);
			await rebuildActivityIds(client);
			await awaitHorizon(db);

			const { cursor } = await readEverything();
			const marker = `after-${crypto.randomUUID()}`;
			await record(marker);
			await awaitHorizon(db);

			// A consumer that had read the rebuilt ledger resumes and gets the new event.
			const next = await readActivity(db, { cursor: decodeCursor(cursor), limit: 500 });
			expect(next.events.map((event) => event.action)).toEqual([marker]);
		});

		it('refuses a cursor issued before a rebuild, which would pass over events', async () => {
			const marker = `superseded-${crypto.randomUUID()}`;
			await record(marker);
			await awaitHorizon(db);
			const before = await readActivity(db, { cursor: null, action: marker });
			expect(before.events).toHaveLength(1);

			await restoreFromAheadServer(1n << 40n);
			await rebuildActivityIds(client);
			await awaitHorizon(db);

			await expect(
				readActivity(db, { cursor: decodeCursor(before.cursor), action: marker })
			).rejects.toThrow(CursorSuperseded);
			// Starting over is what the refusal asks for, and it works.
			const again = await readActivity(db, { cursor: null, action: marker });
			expect(again.events).toHaveLength(1);
			expect(decodeCursor(again.cursor)!.generation).not.toBe(
				decodeCursor(before.cursor)!.generation
			);
		});

		it('refuses a cursor from further on than this server has counted', async () => {
			// A database put back to an earlier moment: its ids fit, its generation
			// is the one the cursor carries, and the cursor was issued at an id this
			// server has not reached. Kept, it would hide every event until the
			// count passed it.
			const marker = `ahead-${crypto.randomUUID()}`;
			await record(marker);
			await awaitHorizon(db);
			const page = await readActivity(db, { cursor: null, action: marker });
			const position = decodeCursor(page.cursor)!;
			// The premise: the cursor as issued is good.
			expect((await readActivity(db, { cursor: position, action: marker })).events).toEqual([]);

			const ahead = encodeCursor({ ...position, xid: position.xid + (1n << 40n) });
			await expect(
				readActivity(db, { cursor: decodeCursor(ahead), action: marker })
			).rejects.toThrow(CursorSuperseded);
		});

		it('fills ids for events a data-only restore loaded without them', async () => {
			// A dump taken without this table's rows, or loaded with triggers off,
			// leaves events with no id: the counts disagree even though no id is high.
			await db.transaction(async (tx) => {
				await tx.execute(
					sql`ALTER TABLE audit_event_xid DISABLE TRIGGER audit_event_xid_forbid_write`
				);
				await tx.execute(
					sql`DELETE FROM audit_event_xid WHERE seq = (SELECT max(seq) FROM audit_event_xid)`
				);
				await tx.execute(
					sql`ALTER TABLE audit_event_xid ENABLE TRIGGER audit_event_xid_forbid_write`
				);
			});

			// An event with no id is one the reader would never deliver.
			await freshly(async (fresh) => {
				await expect(readActivity(fresh, { cursor: null })).rejects.toThrow(ActivityIdsUnfit);
			});

			expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
			await awaitHorizon(db);
			expect((await readEverything()).seqs).toEqual(await ledger());
		});

		it('changes nothing when the ids already fit, so a second run is harmless', async () => {
			await restoreFromAheadServer(1n << 40n);
			expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
			const rebuilt = await storedIds();
			const generation = await storedGeneration();
			const recorded = await rebuiltEvents();

			expect(await rebuildActivityIds(client)).toMatchObject({ status: 'current' });
			expect(await storedIds()).toEqual(rebuilt);
			expect(await storedGeneration()).toBe(generation);
			expect(await rebuiltEvents()).toEqual(recorded);
		});

		it('rebuilds ids that fit when forced, for a database put back to an earlier moment', async () => {
			expect(await rebuildActivityIds(client)).toMatchObject({ status: 'current' });
			const generation = await storedGeneration();
			await awaitHorizon(db);
			const { cursor } = await readEverything();

			const result = await rebuildActivityIds(client, { force: true });
			expect(result).toMatchObject({ status: 'rebuilt' });
			expect(await storedGeneration()).not.toBe(generation);
			await awaitHorizon(db);

			await expect(readActivity(db, { cursor: decodeCursor(cursor) })).rejects.toThrow(
				CursorSuperseded
			);
		});

		it('records the rebuild as one event, numbered like any other', async () => {
			const before = await rebuiltEvents();
			const events = (await ledger()).length;

			const result = await rebuildActivityIds(client, { force: true });
			if (result.status !== 'rebuilt') throw new Error(`expected a rebuild, got ${result.status}`);

			const recorded = (await rebuiltEvents()).slice(before.length);
			// Counts and the generation, and nothing else: `meta` is published.
			expect(recorded).toEqual([
				{
					seq: expect.any(String),
					actorType: 'system',
					meta: { events, generation: result.generation }
				}
			]);
			expect(await storedGeneration()).toBe(result.generation);

			// Through the insert trigger, so the API delivers it, after every event
			// the rebuild renumbered.
			await awaitHorizon(db);
			const { seqs } = await readEverything();
			expect(seqs).toEqual(await ledger());
			expect(seqs.at(-1)).toBe(recorded[0]!.seq);
		});

		it('leaves the write guard in place', async () => {
			await restoreFromAheadServer(1n << 40n);
			await rebuildActivityIds(client);

			expect(
				await rejectionCause(db.execute(sql`INSERT INTO audit_event_xid (xid, seq) VALUES (1, 1)`))
			).toContain('written only by the insert trigger');
			expect(await rejectionCause(db.execute(sql`UPDATE audit_event_xid SET xid = 1`))).toContain(
				'append-only'
			);
			expect(await rejectionCause(db.execute(sql`TRUNCATE audit_event_xid`))).toContain(
				'append-only'
			);
		});

		it('leaves the ledger itself append-only', async () => {
			const marker = `kept-${crypto.randomUUID()}`;
			await record(marker);
			await rebuildActivityIds(client, { force: true });

			expect(
				await rejectionCause(db.execute(sql`DELETE FROM audit_event WHERE action = ${marker}`))
			).toContain('audit_event is append-only: rows cannot be deleted');
			expect(
				await rejectionCause(
					db.execute(sql`DELETE FROM audit_event WHERE action = ${REBUILT_ACTION}`)
				)
			).toContain('audit_event is append-only: rows cannot be deleted');
		});

		it('undoes everything when it fails part-way, the switched-off guard included', async () => {
			await restoreFromAheadServer(1n << 40n);
			const ids = await storedIds();
			const generation = await storedGeneration();
			const recorded = await rebuiltEvents();

			// Fails the refill: after the guard is off and the table emptied, which
			// is the point with the most to put back.
			await db.execute(sql`
				CREATE FUNCTION activity_rebuild_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN
					RAISE EXCEPTION 'refill refused by the test';
				END;
				$$
			`);
			await db.execute(sql`
				CREATE TRIGGER activity_rebuild_test_fail BEFORE INSERT ON audit_event_xid
				FOR EACH STATEMENT EXECUTE FUNCTION activity_rebuild_test_fail()
			`);

			try {
				await expect(rebuildActivityIds(client)).rejects.toThrow('refill refused by the test');
			} finally {
				await db.execute(sql`DROP TRIGGER activity_rebuild_test_fail ON audit_event_xid`);
				await db.execute(sql`DROP FUNCTION activity_rebuild_test_fail()`);
			}

			expect(await storedIds()).toEqual(ids);
			expect(await storedGeneration()).toBe(generation);
			expect(await rebuiltEvents()).toEqual(recorded);
			expect(await rejectionCause(db.execute(sql`UPDATE audit_event_xid SET xid = 1`))).toContain(
				'append-only'
			);
			expect(await rejectionCause(db.execute(sql`TRUNCATE audit_event_xid`))).toContain(
				'append-only'
			);

			// And the next run does the whole job.
			expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
		});

		it('gives up rather than queue audit writes behind a lock it cannot get', async () => {
			const holder = postgres(url, { max: 1 });
			let release!: () => void;
			const released = new Promise<void>((resolve) => (release = resolve));
			let locked!: () => void;
			const lock = new Promise<void>((resolve) => (locked = resolve));
			// What an audit write in a long transaction holds on the table.
			const holding = holder.begin(async (tx) => {
				await tx`LOCK TABLE audit_event IN ROW EXCLUSIVE MODE`;
				locked();
				await released;
			});

			try {
				await lock;
				const ids = await storedIds();
				const started = Date.now();

				await expect(rebuildActivityIds(client, { force: true })).rejects.toMatchObject({
					code: '55P03'
				});

				expect(Date.now() - started).toBeGreaterThanOrEqual(LOCK_TIMEOUT_SECONDS * 1000 - 100);
				expect(await storedIds()).toEqual(ids);
			} finally {
				release();
				await holding;
				await holder.end();
			}
		});
	});

	describe('GET /api/v1/activity around a restore', () => {
		/** What the route answered: a status, and the body or the refusal's message. */
		async function get(
			credential: string,
			cursor: string | null
		): Promise<{ status: number; message?: string; cursor?: string | null }> {
			const { GET } = await import('../../src/routes/api/v1/activity/+server');
			const target = new URL('https://trust.example.com/api/v1/activity?limit=500');
			if (cursor) target.searchParams.set('cursor', cursor);

			try {
				const response = await GET(
					fakeRequestEvent({
						params: {},
						headers: { authorization: `Bearer ${credential}` },
						url: target.toString()
					}) as never
				);
				const body = (await response.json()) as { cursor: string | null };
				return { status: response.status, cursor: body.cursor };
			} catch (cause) {
				if (!isHttpError(cause)) throw cause;
				return { status: cause.status, message: cause.body.message };
			}
		}

		it('answers 503 on unfit ids, serves after the rebuild, and 400 to the cursor it outdated', async () => {
			const { createToken } = await import('../../src/lib/server/api/tokens');
			const { token } = await createToken(db, {
				name: `rebuild-${crypto.randomUUID().slice(0, 8)}`,
				capabilities: ['activity:read'],
				labelIds: [],
				expiresAt: null,
				staffId: await seedStaff(db)
			});

			await awaitHorizon(db);
			const before = await readActivity(db, { cursor: null, limit: 1 });
			expect(before.cursor).not.toBeNull();

			await restoreFromAheadServer(1n << 40n);
			await awaitHorizon(db);

			const unfit = await get(token, null);
			expect(unfit.status).toBe(503);
			// The cause and the command, so the consumer's operator knows whom to ask.
			expect(unfit.message).toContain('tools/rebuild-activity-ids.js');

			await rebuildActivityIds(client);
			await awaitHorizon(db);

			const served = await get(token, null);
			expect(served.status).toBe(200);
			expect(served.cursor).toEqual(expect.any(String));

			const stale = await get(token, before.cursor);
			expect(stale.status).toBe(400);
			expect(stale.message).toContain('start again without a cursor');
		});
	});
});
