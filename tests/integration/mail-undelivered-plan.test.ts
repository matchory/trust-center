import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rolledBack } from '../helpers/db';
import { schema, type Db } from '../../src/lib/server/db';
import { countUndelivered, listUndelivered } from '../../src/lib/server/mail/undelivered';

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

/** On ninety days of settled mail, one in a hundred given up on, and a few still being tried. */
async function planOf(run: (db: Db) => Promise<unknown>): Promise<string> {
	logged = [];
	await run(db);
	expect(logged).toHaveLength(1);
	const { query, params } = logged[0]!;

	return rolledBack(sql, async (tx) => {
		await tx.unsafe(
			`INSERT INTO outbound_email
				("to", template, locale, payload, status, attempts, last_error, next_attempt_at, created_at)
			 SELECT 'plan-' || g || '@example.test', 'subscription_notice', 'de', '{}', state, 6,
			        CASE WHEN state <> 'sent' THEN 'connection' END, at, at
			 FROM (
				SELECT g, now() - make_interval(mins => g * 2) AS at,
				       CASE WHEN g <= 20 THEN 'pending' WHEN g % 100 = 0 THEN 'failed' ELSE 'sent' END AS state
				FROM generate_series(1, 50000) g
			 ) mail`
		);
		await tx.unsafe('ANALYZE outbound_email');
		const rows = await tx.unsafe(`EXPLAIN ${query}`, params as never[]);
		return rows.map((row) => row['QUERY PLAN']).join('\n');
	});
}

it.each([
	['count', countUndelivered],
	['list', listUndelivered]
])('the %s of undelivered mail reads none that was delivered', async (_name, run) => {
	const plan = await planOf(run);

	expect(plan).toContain('outbound_email_failed_idx');
	expect(plan).toContain('outbound_email_claim_idx');
	expect(plan).not.toContain('Seq Scan on outbound_email');
});
