import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rolledBack } from '../helpers/db';
import { activity, downloads, headline, resolveScope } from '../../src/lib/server/analytics';
import { schema, type Db } from '../../src/lib/server/db';

let sql: postgres.Sql;
let db: Db;

let logged: { query: string; params: unknown[] }[] = [];

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'admins',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de'
	});
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
	db = drizzle(sql, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});
});

afterAll(async () => {
	await sql.end();
});

/** The log cannot be deleted from, so the rows that give the planner a table to weigh are rolled back. */
async function downloadPlans(): Promise<string[]> {
	const scope = await resolveScope(db, { window: 30, timezone: 'UTC' });
	logged = [];
	await downloads(db, scope);
	await activity(db, scope);
	await headline(db, scope);
	const statements = logged.filter((entry) => entry.query.includes('from "audit_event"'));

	return rolledBack(sql, async (tx) => {
		await tx.unsafe(
			`INSERT INTO audit_event (at, actor_type, action, meta)
			 SELECT now() - (g % 365) * interval '1 day', 'system',
			        CASE WHEN g % 20 = 0 THEN 'document.downloaded' ELSE 'plan.filler.' || (g % 40) END,
			        '{"tier":"public"}'::jsonb
			 FROM generate_series(1, 20000) g`
		);
		await tx.unsafe('ANALYZE audit_event');
		const plans: string[] = [];
		for (const statement of statements) {
			const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
			plans.push(rows.map((row) => row['QUERY PLAN']).join('\n'));
		}
		return plans;
	});
}

it('finds a window’s downloads by action and time, with neither left to a filter', async () => {
	const plans = await downloadPlans();

	expect(plans).toHaveLength(3);
	for (const plan of plans) {
		expect(plan).toContain('audit_event_action_at_idx');
		expect(plan).toMatch(/Index Cond: \(\(action = [^\n]*\) AND \(at >= /);
	}
});
