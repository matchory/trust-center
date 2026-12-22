import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { listRequestsForAdmin, statusesForSegment } from '../../src/lib/server/access/requests';
import { schema, type Db } from '../../src/lib/server/db';

/** The emitted SQL, not a copy: a partial index whose predicate drifts is silently unused. */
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
 * A small table is cheapest to scan, and a bitmap scan uses the index but loses its order; with
 * both off, the plan shows whether the index can deliver the order at all.
 */
async function queuePlan(): Promise<string> {
	logged = [];
	await listRequestsForAdmin(db, { statuses: statusesForSegment('all'), limit: 5 });

	const statement = logged[0];
	if (!statement) throw new Error('listRequestsForAdmin emitted no statement');

	return sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		// ANALYZE, or the plan depends on whether autovacuum has run. A sort is still planned when
		// nothing else gives the order.
		await tx.unsafe('ANALYZE access_request');
		await tx.unsafe('ANALYZE requester');
		await tx.unsafe('SET LOCAL enable_sort = off');
		// `enable_sort` does not cover it: another index plus Incremental Sort could win.
		await tx.unsafe('SET LOCAL enable_incremental_sort = off');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

it('serves the Overview’s five rows from the index, and joins by primary key', async () => {
	const plan = await queuePlan();

	// Its name is not enough: declared `DESC NULLS LAST`, it is used and the plan still sorts.
	expect(plan).toContain('access_request_created_idx');
	expect(plan).not.toContain('Sort');
	expect(plan).toContain('requester_pkey');
	expect(plan).not.toContain('Hash Join');
});
