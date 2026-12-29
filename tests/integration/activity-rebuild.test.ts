import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import {
	ActivityIdsUnfit,
	activityIdsFit,
	currentHorizon
} from '../../src/lib/server/audit/stream';
import {
	CursorSuperseded,
	decodeCursor,
	encodeCursor,
	readActivity
} from '../../src/lib/server/rest/activity';
import {
	LOCK_TIMEOUT_SECONDS,
	REBUILT_ACTION,
	rebuildActivityIds
} from '../../tools/activity-ids.js';
import { buildBatch, readCursor } from '../../src/lib/server/auditsink/reader';
import { auditBatch, eventDelivery, eventEndpoint } from '../../src/lib/server/db/schema';
import {
	createChannel,
	createEndpoint as createServiceEndpoint,
	setEndpointEnabled
} from '../../src/lib/server/egress/endpoints';
import { batchRow } from '../helpers/auditsink';
import { fanOut } from '../../src/lib/server/egress/fanout';
import { rejectionCause } from '../helpers/db';
import { createEndpoint } from '../helpers/egress';
import { awaitHorizon } from '../helpers/horizon';
import { fakeRequestEvent } from '../helpers/request-event';
import { createApiClient } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';

// A database of its own: one id above the server's count makes the reader refuse the whole ledger,
// so a worker killed mid-case would break every later file in the shared one.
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

	// The route's `getDb()` reads the environment on first call.
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.com',
		EVENT_SIGNING_KEY: 'k'.repeat(32),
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

// `activityIdsFit` remembers a yes per handle, so a case that breaks the ids needs a new one.
async function freshly<T>(run: (fresh: Db) => Promise<T>): Promise<T> {
	const handle = createDb(url);
	try {
		return await run(handle.db);
	} finally {
		await handle.close();
	}
}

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

// In file order: the first case needs a database no rebuild has touched.
describe('activity ids', { shuffle: false }, () => {
	describe('rebuildActivityIds', () => {
		it('refuses a cursor from before a rebuild', async () => {
			const marker = `superseded-${crypto.randomUUID()}`;
			await record(`${marker}.first`);
			await record(`${marker}.second`);
			await awaitHorizon(db);

			expect(await storedGeneration()).toBeNull();
			const first = await readActivity(db, { cursor: null, action: marker, limit: 1 });
			const cursor = decodeCursor(first.cursor);

			const resumed = await readActivity(db, { cursor, action: marker });
			expect(resumed.events.map((event) => event.action)).toEqual([`${marker}.second`]);

			expect(await rebuildActivityIds(client, { force: true })).toMatchObject({
				status: 'rebuilt'
			});
			await awaitHorizon(db);

			await expect(readActivity(db, { cursor })).rejects.toThrow(CursorSuperseded);
		});

		it('refuses to serve a ledger restored from a server further on, until it is rebuilt', async () => {
			const marker = `restored-${crypto.randomUUID()}`;
			for (let index = 0; index < 3; index++) await record(marker);
			await awaitHorizon(db);
			expect((await readActivity(db, { cursor: null, action: marker })).events).toHaveLength(3);

			await restoreFromAheadServer(1n << 40n);
			await awaitHorizon(db);

			await freshly(async (fresh) => {
				expect(await activityIdsFit(fresh)).toBe(false);
				await expect(readActivity(fresh, { cursor: null, limit: 500 })).rejects.toThrow(
					ActivityIdsUnfit
				);

				expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
				await awaitHorizon(db);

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
			const again = await readActivity(db, { cursor: null, action: marker });
			expect(again.events).toHaveLength(1);
			expect(decodeCursor(again.cursor)!.generation).not.toBe(
				decodeCursor(before.cursor)!.generation
			);
		});

		it('refuses a cursor from further on than this server has counted', async () => {
			const marker = `ahead-${crypto.randomUUID()}`;
			await record(marker);
			await awaitHorizon(db);
			const page = await readActivity(db, { cursor: null, action: marker });
			const position = decodeCursor(page.cursor)!;
			expect((await readActivity(db, { cursor: position, action: marker })).events).toEqual([]);

			const ahead = encodeCursor({ ...position, xid: position.xid + (1n << 40n) });
			await expect(
				readActivity(db, { cursor: decodeCursor(ahead), action: marker })
			).rejects.toThrow(CursorSuperseded);
		});

		it('fills ids for events a data-only restore loaded without them', async () => {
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

		it('leaves the webhooks and the sink where they stopped when forced', async () => {
			const options = { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 };
			const endpointId = await createEndpoint(db, ['forced.*']);
			await awaitHorizon(db);
			while (await buildBatch(db, options));
			const cursors = async () => [
				await readCursor(db),
				await db.select().from(eventEndpoint).where(eq(eventEndpoint.id, endpointId))
			];
			const stopped = await cursors();
			await record('forced.unread');

			await rebuildActivityIds(client, { force: true });
			expect(await cursors()).toEqual(stopped);

			await awaitHorizon(db);
			const batch = await buildBatch(db, options);
			expect(
				[...new TextDecoder().decode(batch!.body).matchAll(/"action":"([^"]+)"/g)].map((m) => m[1])
			).toEqual(['forced.unread', REBUILT_ACTION]);
			expect((await db.transaction((tx) => fanOut(tx))).enqueued).toBe(1);
		});

		it('marks an event as long as any reader’s cursor is ahead, though every stored id fits', async () => {
			await rebuildActivityIds(client, { force: true });
			await awaitHorizon(db);
			const head = await readCursor(db);
			const ahead = (await currentHorizon(db)) + 50n;
			await db
				.insert(auditBatch)
				.values(batchRow({ prev: [head.xid, head.seq], cursor: [ahead, 0n], rowCount: 0 }));

			await record('ahead.unread');
			for (let index = 0; index < 60; index++) await db.execute(sql`SELECT pg_current_xact_id()`);
			await awaitHorizon(db);
			expect(await activityIdsFit(db)).toBe(false);

			await rebuildActivityIds(client);
			await awaitHorizon(db);
			const batch = await buildBatch(db, { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 });
			expect(new TextDecoder().decode(batch!.body)).toContain('"action":"ahead.unread"');
		});

		it('sets no endpoint past the backlog while the ids do not fit, as the place is not known', async () => {
			await record('stored.before');
			await awaitHorizon(db);
			const id = await createEndpoint(db, ['skipped.*']);
			await restoreFromAheadServer(1n << 40n);
			await record('skipped.since-restore');

			const actor = { staffUserId: await seedStaff(db), ip: null };
			const refused = { field: 'restored' };
			await expect(
				setEndpointEnabled(db, 'webhook', id, { enabled: true, skipBacklog: true }, actor)
			).rejects.toMatchObject(refused);
			await expect(
				createServiceEndpoint(
					db,
					{
						name: 'new',
						url: 'https://hooks.example.test/a',
						patterns: ['skipped.*']
					},
					actor,
					{ signingKey: 'k'.repeat(32) }
				)
			).rejects.toMatchObject(refused);
			await expect(
				createChannel(
					db,
					{
						name: 'new',
						channel: 'https://acme.slack.com/archives/C0123456789',
						topics: ['requests_waiting'],
						decisions: false
					},
					actor,
					{ signingKey: undefined, channels: { slack: { botToken: 'xoxb-test' } } }
				)
			).rejects.toMatchObject(refused);

			const post = (fields: Record<string, string>) => {
				const body = new FormData();
				for (const [key, value] of Object.entries(fields)) body.append(key, value);
				const event = fakeRequestEvent({
					params: { id },
					locals: { staff: { id: actor.staffUserId, role: 'admin' }, locale: 'en' } as never
				});
				return { ...event, request: new Request(event.url, { method: 'POST', body }) } as never;
			};
			const list =
				await import('../../src/routes/(admin)/admin/settings/integrations/+page.server');
			const detail =
				await import('../../src/routes/(admin)/admin/settings/integrations/[id=uuid]/+page.server');
			const answer = { status: 400, data: refused };
			expect(await detail.actions.enable!(post({ skipBacklog: 'true' }))).toMatchObject(answer);
			expect(
				await list.actions.create!(
					post({
						name: 'new',
						url: 'https://hooks.example.test/a',
						patterns: 'skipped.*'
					})
				)
			).toMatchObject(answer);

			await rebuildActivityIds(client);
			await awaitHorizon(db);
			await setEndpointEnabled(db, 'webhook', id, { enabled: true, skipBacklog: true }, actor);
			await db.transaction((tx) => fanOut(tx));
			expect(
				await db.select().from(eventDelivery).where(eq(eventDelivery.endpointId, id))
			).toHaveLength(0);
		});

		it('records the rebuild as one event, numbered like any other', async () => {
			const before = await rebuiltEvents();
			const events = (await ledger()).length;

			const result = await rebuildActivityIds(client, { force: true });
			if (result.status !== 'rebuilt') throw new Error(`expected a rebuild, got ${result.status}`);

			const recorded = (await rebuiltEvents()).slice(before.length);
			expect(recorded).toEqual([
				{
					seq: expect.any(String),
					actorType: 'system',
					meta: { events, generation: result.generation }
				}
			]);
			expect(await storedGeneration()).toBe(result.generation);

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

			// Fails after the guard is off and the table is emptied, where there is most to put back.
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

			expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
		});

		it('gives up rather than queue audit writes behind a lock it cannot get', async () => {
			const holder = postgres(url, { max: 1 });
			let release!: () => void;
			const released = new Promise<void>((resolve) => (release = resolve));
			let locked!: () => void;
			const lock = new Promise<void>((resolve) => (locked = resolve));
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

	describe('GET /api/v2/activity around a restore', () => {
		async function get(
			credential: string,
			cursor: string | null
		): Promise<{ status: number; message?: string; cursor?: string | null }> {
			const { GET } = await import('../../src/routes/api/v2/activity/+server');
			const target = new URL('https://trust.example.com/api/v2/activity?limit=500');
			if (cursor) target.searchParams.set('cursor', cursor);

			const response = await GET(
				fakeRequestEvent({
					params: {},
					headers: { authorization: `Bearer ${credential}` },
					url: target.toString()
				}) as never
			);
			const body = (await response.json()) as { cursor?: string | null; detail?: string };
			return { status: response.status, message: body.detail, cursor: body.cursor };
		}

		it('answers 503 on unfit ids, serves after the rebuild, and 422 to the cursor it outdated', async () => {
			const { secret: token } = await createApiClient(db, {
				scopes: ['activity:read'],
				staffId: await seedStaff(db)
			});

			await awaitHorizon(db);
			const before = await readActivity(db, { cursor: null, limit: 1 });
			expect(before.cursor).not.toBeNull();

			await restoreFromAheadServer(1n << 40n);
			await awaitHorizon(db);

			const unfit = await get(token, null);
			expect(unfit.status).toBe(503);
			expect(unfit.message).toContain('tools/rebuild-activity-ids.js');

			await rebuildActivityIds(client);
			await awaitHorizon(db);

			const served = await get(token, null);
			expect(served.status).toBe(200);
			expect(served.cursor).toEqual(expect.any(String));

			const stale = await get(token, before.cursor);
			expect(stale.status).toBe(422);
			expect(stale.message).toContain('start again without a cursor');
		});
	});
});
