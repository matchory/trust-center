import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, type Db } from '../../src/lib/server/db';
import { createGrant } from '../../src/lib/server/oauth/grants';
import { sweepOAuthTokens } from '../../src/lib/server/oauth/tokens';
import { seedStaff } from '../setup/fixtures';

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

/** The grant the planner's rows hang from, with what it needs to exist. */
let fixture: { staffId: string; clientId: string; grantId: string };

beforeAll(async () => {
	sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
	db = drizzle(sql, {
		schema,
		logger: { logQuery: (query, params) => logged.push({ query, params }) }
	});

	const staffId = await seedStaff(db);
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent.example/oauth/client.json?${randomUUID()}`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	const grantId = await createGrant(db, {
		staffId,
		clientId: client!.id,
		clientHost: 'agent.example',
		resource: 'https://trust.example.com/mcp',
		consentedRole: 'admin'
	});
	fixture = { staffId, clientId: client!.id, grantId };
});

afterAll(async () => {
	await db.delete(schema.oauthToken).where(eq(schema.oauthToken.grantId, fixture.grantId));
	await db.delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, fixture.grantId));
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, fixture.clientId));
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, fixture.staffId));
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
		// The table as it is in use: a few thousand spent refresh tokens and next
		// to nothing unspent. Without them every index is one page and the
		// planner's pick between two that both avoid a scan is a coin toss, which
		// the rows other files left behind then decide. Rolled back with the
		// transaction, statistics included.
		await tx.unsafe(
			`INSERT INTO oauth_token (grant_id, kind, token_hash, expires_at, used_at)
			 SELECT $1, 'refresh', 'plan-' || g || '-' || gen_random_uuid(), now() + interval '30 days', now()
			 FROM generate_series(1, 5000) g`,
			[fixture.grantId]
		);
		await tx.unsafe('ANALYZE oauth_token');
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
	const [lapsed, revoked, jtis, principalTokens, ...rest] = await sweepPlans();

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
	// Spent assertion ids by their expiry: one row per assertion ever exchanged.
	expect(jtis).toContain('oauth_assertion_jti_expires_idx');
	expect(jtis).not.toContain('Seq Scan');
	// A service principal's lapsed tokens by their expiry: one row per token issued.
	expect(principalTokens).toContain('service_principal_token_expires_idx');
	expect(principalTokens).not.toContain('Seq Scan');
});
