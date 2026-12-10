import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import { decodeCursor, readActivity } from '../../src/lib/server/api/activity';
import { rebuildActivityIds } from '../../tools/activity-ids.js';
import { rejectionCause } from '../helpers/db';
import { awaitHorizon } from '../helpers/horizon';

/**
 * The operator's rebuild after a restore or a move (docs/self-hosting.md §6),
 * against the failure it exists for: stored ids from a server that had counted
 * further than this one, which hide the whole ledger from `/api/v1/activity`.
 *
 * A restore is simulated the way drizzle/0043's backfill writes ids: past the
 * table's guard, inside one transaction. Every id in the shared database is
 * moved, and the rebuild under test is what puts them back, so the file leaves
 * the ledger readable for the files after it.
 */
let db: Db;
let close: () => Promise<void>;
let client: postgres.Sql;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	client = postgres(url, { max: 1, onnotice: () => {} });
});

afterAll(async () => {
	// Whatever a failed case left behind, the ledger is readable again.
	await rebuildActivityIds(client);
	await client.end();
	await close();
});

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

describe('rebuildActivityIds', () => {
	it('makes a ledger restored from a server further on readable again, in order', async () => {
		const marker = `restored-${crypto.randomUUID()}`;
		// Three transactions, so the restored ids are three distinct numbers.
		for (let index = 0; index < 3; index++) {
			await recordEvent(db, { action: marker, actor: { type: 'system', id: null } });
		}
		await awaitHorizon(db);
		expect((await readActivity(db, { cursor: null, action: marker })).events).toHaveLength(3);

		await restoreFromAheadServer(1n << 40n);

		// The failure: every restored event sits above the horizon, unread.
		await awaitHorizon(db);
		expect((await readActivity(db, { cursor: null, limit: 500 })).events).toEqual([]);

		expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });

		await awaitHorizon(db);
		const { seqs } = await readEverything();
		expect(seqs).toEqual(await ledger());
		expect(seqs.length).toBeGreaterThanOrEqual(3);
	});

	it('gives an event written after the rebuild a place after every rebuilt one', async () => {
		await restoreFromAheadServer(1n << 40n);
		await rebuildActivityIds(client);
		await awaitHorizon(db);

		const { cursor } = await readEverything();
		const marker = `after-${crypto.randomUUID()}`;
		await recordEvent(db, { action: marker, actor: { type: 'system', id: null } });
		await awaitHorizon(db);

		// A consumer that had read the rebuilt ledger resumes and gets the new event.
		const next = await readActivity(db, { cursor: decodeCursor(cursor), limit: 500 });
		expect(next.events.map((event) => event.action)).toEqual([marker]);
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

		expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
		await awaitHorizon(db);
		expect((await readEverything()).seqs).toEqual(await ledger());
	});

	it('changes nothing when the ids already fit, so a second run is harmless', async () => {
		await restoreFromAheadServer(1n << 40n);
		expect(await rebuildActivityIds(client)).toMatchObject({ status: 'rebuilt' });
		const rebuilt = await storedIds();

		expect(await rebuildActivityIds(client)).toMatchObject({ status: 'current' });
		expect(await storedIds()).toEqual(rebuilt);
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
});
