import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, type Db } from '../../src/lib/server/db';
import { eventEndpoint } from '../../src/lib/server/db/schema';
import { listEndpoints } from '../../src/lib/server/egress/endpoints';
import { createEndpoint } from '../helpers/egress';

// Asserts no `Sort`: an index declared with a bare `.desc()` (NULLS LAST) is used and sorted anyway.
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

	// A small table is cheapest to scan and sort, so ask only whether the ordered plan is possible.
	const plan = await sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		await tx.unsafe('SET LOCAL enable_bitmapscan = off');
		await tx.unsafe('ANALYZE event_delivery');
		await tx.unsafe('SET LOCAL enable_sort = off');
		// With only `enable_sort` off the planner may still choose an Incremental Sort.
		await tx.unsafe('SET LOCAL enable_incremental_sort = off');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});

	expect(plan).toContain('event_delivery_outcome_idx');
	expect(plan).not.toContain('Sort');
});
