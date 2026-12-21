import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodeCursor, readActivity } from '../../src/lib/server/rest/activity';
import { recordEvent } from '../../src/lib/server/audit';
import { schema, type Db } from '../../src/lib/server/db';
import { awaitHorizon } from '../helpers/horizon';

/**
 * `ACTIVITY-SCAN`'s guard: an `/api/v1/activity` page walks
 * `audit_event_xid`'s primary key in order and stops at the limit, rather than
 * scanning and sorting the ledger.
 *
 * Built the way `queue-plan.test.ts` is, for its reasons: it EXPLAINs the
 * statement `readActivity` actually emitted, captured through a drizzle
 * logger; sequential and bitmap scans are priced out so a small table answers
 * *can* this plan be produced rather than *will* it be at this size; and
 * sorting is priced out too, which still leaves a `Sort` in the plan when
 * nothing else can deliver the order. The `Sort` assertion is the one that
 * matters: a keyset whose ORDER BY disagrees with the index (a text alias, a
 * different direction) uses the index for its condition and sorts anyway.
 */
let sql: postgres.Sql;
let db: Db;

let logged: { query: string; params: unknown[] }[] = [];

beforeAll(() => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
	db = drizzle(sql, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});
});

afterAll(async () => {
	await sql.end();
});

/**
 * The page query `readActivity` emitted. Its checks and its horizon read come
 * first and two of them name the same table, so the page is found by the join
 * only it makes.
 */
async function pagePlan(input: Parameters<typeof readActivity>[1]): Promise<string> {
	logged = [];
	await readActivity(db, input);

	const statement = logged.find((entry) => entry.query.includes('JOIN audit_event e'));
	if (!statement) throw new Error('readActivity emitted no page query');

	return sql.begin(async (tx) => {
		await tx.unsafe('ANALYZE audit_event');
		await tx.unsafe('ANALYZE audit_event_xid');
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		await tx.unsafe('SET LOCAL enable_sort = off');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

it('serves the first page from the keyset index, in order, without a sort', async () => {
	const plan = await pagePlan({ cursor: null, limit: 500 });

	expect(plan).toContain('audit_event_xid_xid_seq_pk');
	expect(plan).not.toContain('Sort');
	// Each event is fetched by `seq`, not the ledger hashed to join a page.
	expect(plan).toContain('audit_event_seq_unique');
	expect(plan).not.toContain('Hash Join');
});

it('serves a page from a cursor and an action filter the same way', async () => {
	// A cursor the server issued: one naming no event is refused before the page.
	await recordEvent(db, { action: 'activity_plan.marker', actor: { type: 'system', id: null } });
	await awaitHorizon(db);
	const first = await readActivity(db, { cursor: null, limit: 1 });
	const plan = await pagePlan({
		cursor: decodeCursor(first.cursor),
		action: 'access_request',
		limit: 100
	});

	expect(plan).toContain('audit_event_xid_xid_seq_pk');
	expect(plan).not.toContain('Sort');
	expect(plan).not.toContain('Hash Join');
});
