import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodeCursor, readActivity } from '../../src/lib/server/rest/activity';
import { recordEvent } from '../../src/lib/server/audit';
import { schema, type Db } from '../../src/lib/server/db';
import { awaitHorizon } from '../helpers/horizon';

// With scans and sorts priced out, a `Sort` appears only if the index cannot deliver the order.
// The index's name alone would pass on an index that is used for its condition and sorted anyway.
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

// The statements before the page name the same tables; only the page has the join.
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
	expect(plan).toContain('audit_event_seq_unique');
	expect(plan).not.toContain('Hash Join');
});

it('serves a page from a cursor and an action filter the same way', async () => {
	// Must be a cursor the server issued: one naming no event is refused before the page.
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
