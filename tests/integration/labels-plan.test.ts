import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { labelIdsForDomain } from '../../src/lib/server/access/labels';
import { schema, type Db } from '../../src/lib/server/db';

/**
 * `LABELS-FULL-SCAN`'s guard: `labelIdsForDomain` must reach `domain_label`
 * through an index, not by reading every fact a CRM has asserted.
 *
 * It EXPLAINs the statement the function actually emitted, captured through a
 * drizzle logger, for the reason `queue-plan.test.ts` gives: a copy of the SQL
 * written out here would only prove the copy.
 *
 * `enable_seqscan = off` turns the question into *can* this be answered
 * without a sequential scan, which is the property that survives the table
 * growing; a handful of rows is cheapest to scan whatever indexes exist. The
 * setting only prices a sequential scan out, so a query with no indexable
 * predicate still plans one and the assertion fails.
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

it('reads only candidate patterns, through the pattern index', async () => {
	logged = [];
	await labelIdsForDomain(db, 'a.b.acme.example');

	const statement = logged[0];
	if (!statement) throw new Error('labelIdsForDomain emitted no statement');

	const plan = await sql.begin(async (tx) => {
		await tx.unsafe('ANALYZE domain_label');
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});

	expect(plan).not.toContain('Seq Scan');
	// The index name alone is not the property. With the WHERE removed and
	// sequential scans priced out, the planner reads the whole table through
	// this same index (an Index Only Scan with no condition): no `Seq Scan`, the
	// right name, and every row read. The condition on `pattern` is the narrowing.
	expect(plan).toContain('domain_label_pattern_label_unique');
	expect(plan).toMatch(/Index Cond: \(pattern = ANY /);
});
