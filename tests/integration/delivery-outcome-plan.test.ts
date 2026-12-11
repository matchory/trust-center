import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, type Db } from '../../src/lib/server/db';
import { eventEndpoint } from '../../src/lib/server/db/schema';
import { listEndpoints } from '../../src/lib/server/egress/endpoints';
import { createEndpoint } from '../helpers/egress';

/**
 * `event_delivery_outcome_idx` exists for one read: the newest delivery per
 * endpoint, a `DISTINCT ON` ordered `endpoint_id, created_at DESC, id DESC`.
 * The same guard as `queue-plan.test.ts`, for the failure CLAUDE.md names: a
 * bare `.desc()` in an index emits `DESC NULLS LAST`, a bare `ORDER BY … DESC`
 * means `NULLS FIRST`, and Postgres treats the two as different orderings. The
 * index was declared the first way; the read used it and sorted anyway.
 *
 * So this EXPLAINs the statement `listEndpoints` actually emitted and asserts
 * there is no `Sort` in it. The index's name alone would pass on an index that
 * had stopped helping.
 */
let sql: postgres.Sql;
let db: Db;
let endpointId: string;

let logged: { query: string; params: unknown[] }[] = [];

beforeAll(async () => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
	db = drizzle(sql, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});
	endpointId = await createEndpoint(db, []);
});

afterAll(async () => {
	await db.delete(eventEndpoint).where(eq(eventEndpoint.id, endpointId));
	await sql.end();
});

it('reads the newest delivery per endpoint in index order, without a sort', async () => {
	logged = [];
	await listEndpoints(db);

	const statement = logged.find((entry) => entry.query.includes('DISTINCT ON'));
	if (!statement) throw new Error('listEndpoints emitted no DISTINCT ON statement');

	// A small table is cheapest to scan and sort whatever indexes exist, so the
	// question asked is whether the ordered plan can be produced at all (see
	// queue-plan.test.ts for why both settings go off).
	const plan = await sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		// As queue-plan.test.ts does, and for the reason it gives: statistics
		// refreshed mid-suite must not decide this, and a sort is still planned
		// when the index cannot deliver the order.
		await tx.unsafe('ANALYZE event_delivery');
		await tx.unsafe('SET LOCAL enable_sort = off');
		// A separate switch: with only `enable_sort` off, the planner may still
		// pick another index plus an Incremental Sort when the statistics favour
		// it, and the test then fails on whichever plan won that run.
		await tx.unsafe('SET LOCAL enable_incremental_sort = off');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});

	expect(plan).toContain('event_delivery_outcome_idx');
	expect(plan).not.toContain('Sort');
});
