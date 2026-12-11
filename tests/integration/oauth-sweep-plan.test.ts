import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, type Db } from '../../src/lib/server/db';
import { sweepOAuthTokens } from '../../src/lib/server/oauth/tokens';

/**
 * The hourly token sweep must not read the whole table. Spent refresh tokens
 * are kept for the life of their grant, on purpose, so `oauth_token` grows
 * with every refresh ever made, while what the sweep is after is small: the
 * unspent tokens that have lapsed, and the tokens of revoked grants.
 *
 * As in `queue-plan.test.ts`, this asserts the plan of the SQL the sweep
 * actually emitted, not of a copy: `oauth_token_unspent_expires_idx` is a
 * partial index, Postgres offers one only when it can prove the statement's
 * predicate implies the index's, and a copy written out here would only prove
 * that the copy still does.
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
 * The plans of the sweep's statements. Sequential scans are priced out, which
 * turns the question from what the planner picks on a table of a few rows into
 * whether an index can serve the statement at all: with none that can, the
 * plan is a sequential scan whatever the setting says.
 */
async function sweepPlans(): Promise<string[]> {
	logged = [];
	await sweepOAuthTokens(db);
	const statements = [...logged];
	if (statements.length === 0) throw new Error('sweepOAuthTokens emitted no statement');

	return sql.begin(async (tx) => {
		await tx.unsafe('SET LOCAL enable_seqscan = off');
		const plans: string[] = [];
		for (const statement of statements) {
			const rows = await tx.unsafe(`EXPLAIN ${statement.query}`, statement.params as never[]);
			plans.push(rows.map((row) => row['QUERY PLAN']).join('\n'));
		}
		return plans;
	});
}

it('finds lapsed unspent tokens and revoked grants’ tokens by index', async () => {
	const [lapsed, revoked, ...rest] = await sweepPlans();

	expect(rest).toHaveLength(0);
	// The unspent tokens by their expiry, and each one's sibling by the token
	// they share: neither read needs the spent rows the table is mostly made of.
	expect(lapsed).toContain('oauth_token_unspent_expires_idx');
	expect(lapsed).toContain('oauth_token_parent_idx');
	expect(lapsed).not.toContain('Seq Scan');
	// A revoked grant's tokens by their grant. The grants themselves are read
	// whole: there is one row per connection ever made, not per refresh.
	expect(revoked).toContain('oauth_token_grant_idx');
	expect(revoked).not.toContain('Seq Scan on oauth_token');
});
