import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { labelIdsForDomain } from '../../src/lib/server/access/labels';
import { schema, type Db } from '../../src/lib/server/db';

// `enable_seqscan = off` only prices the scan out, so a query no index can answer still plans one.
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
	// The name alone would pass on an Index Only Scan of the whole table; the condition is the narrowing.
	expect(plan).toContain('domain_label_pattern_label_unique');
	expect(plan).toMatch(/Index Cond: \(pattern = ANY /);
});
