import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rolledBack } from '../helpers/db';
import { schema, type Db } from '../../src/lib/server/db';
import { sweepUnverifiedRequests } from '../../src/lib/server/jobs';
import { sweepSettledMail } from '../../src/lib/server/retention';

/**
 * The sweeps that touch `outbound_email` must read only the rows they change.
 * The retention sweep runs every six hours over a table holding every mail of
 * the retention window, and the request sweep every fifteen minutes, matching
 * mail by address. As in `queue-plan.test.ts`, this EXPLAINs the SQL the sweeps
 * actually emitted, on a table filled to a size in use and analysed.
 */
let sql: postgres.Sql;
let db: Db;

/** Every statement the query builder emitted, in order. */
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
 * The plans of `statements`, on a queue of fifty thousand settled mails spread
 * over ninety days, each to its own address. Rolled back with the transaction,
 * statistics included.
 */
async function plansOf(statements: { query: string; params: unknown[] }[]): Promise<string[]> {
	return rolledBack(sql, async (tx) => {
		await tx.unsafe(
			`INSERT INTO outbound_email (\"to\", template, locale, payload, status, created_at)
			 SELECT 'plan-' || g || '@example.test', 'verify_request', 'de', '{}', 'sent',
			        now() - make_interval(mins => g * 2)
			 FROM generate_series(1, 50000) g`
		);
		await tx.unsafe('ANALYZE outbound_email');
		const plans: string[] = [];
		for (const statement of statements) {
			const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
			plans.push(rows.map((row) => row['QUERY PLAN']).join('\n'));
		}
		return plans;
	});
}

it('finds the settled mail past the retention window by its age', async () => {
	logged = [];
	await sweepSettledMail(db, { retentionDays: 60 });

	const [plan] = await plansOf(logged);

	expect(plan).toContain('outbound_email_created_idx');
	expect(plan).not.toContain('Seq Scan');
});

it('finds a swept request’s confirmation mail by its address', async () => {
	await db.insert(schema.accessRequest).values({
		status: 'unverified',
		submittedEmail: `plan-${randomUUID()}@example.test`,
		submittedName: 'Plan',
		submittedCompany: 'Plan',
		createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000)
	});

	logged = [];
	await sweepUnverifiedRequests(db, 30);
	const mail = logged.filter((statement) => /^update "outbound_email"/i.test(statement.query));
	expect(mail).toHaveLength(2);

	const [pending, every] = await plansOf(mail);
	// The pending ones are few and the drain's index already holds them.
	expect(pending).not.toContain('Seq Scan on outbound_email');
	// Every mail to the address, settled ones included, needs the address.
	expect(every).toContain('outbound_email_to_idx');
	expect(every).not.toContain('Seq Scan on outbound_email');
});
