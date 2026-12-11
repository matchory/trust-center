import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	oauthAssertionJti,
	oauthClient,
	oauthGrant,
	staffUser
} from '../../src/lib/server/db/schema';
import { rejectionCause } from '../helpers/db';

/**
 * The closed vocabularies of the OAuth tables (operations spec §Identity and
 * OAuth). A CHECK fires before the foreign keys, so a dangling grant id is
 * enough to reach it and nothing is written either way.
 */
let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

it("oauth_token kind check rejects 'other'", async () => {
	expect(
		await rejectionCause(
			db.execute(sql`
				INSERT INTO oauth_token (grant_id, kind, token_hash, expires_at)
				VALUES (${randomUUID()}, 'other', ${randomUUID()}, now())
			`)
		)
	).toMatch(/oauth_token_kind_check/);
});

it("pending_action outcome check rejects 'maybe'", async () => {
	expect(
		await rejectionCause(
			db.execute(sql`
				INSERT INTO pending_action (grant_id, operation, input, description, expires_at, outcome)
				VALUES (${randomUUID()}, 'controls.update', '{}'::jsonb, 'x', now(), 'maybe')
			`)
		)
	).toMatch(/pending_action_outcome_check/);
});

it("pending_action confirmed_via check rejects 'email'", async () => {
	expect(
		await rejectionCause(
			db.execute(sql`
				INSERT INTO pending_action (grant_id, operation, input, description, expires_at, confirmed_via)
				VALUES (${randomUUID()}, 'controls.update', '{}'::jsonb, 'x', now(), 'email')
			`)
		)
	).toMatch(/pending_action_confirmed_via_check/);
});

it('a jti is unique per issuer, not globally', async () => {
	const issuerA = `https://issuer.test/${randomUUID()}`;
	const issuerB = `https://issuer.test/${randomUUID()}`;
	const jti = randomUUID();
	const expiresAt = new Date(Date.now() + 60_000);
	try {
		await db.insert(oauthAssertionJti).values({ issuer: issuerA, jti, expiresAt });
		await db.insert(oauthAssertionJti).values({ issuer: issuerB, jti, expiresAt });
		const again = await db
			.insert(oauthAssertionJti)
			.values({ issuer: issuerA, jti, expiresAt })
			.onConflictDoNothing()
			.returning();
		expect(again).toEqual([]);
	} finally {
		await db.delete(oauthAssertionJti).where(inArray(oauthAssertionJti.issuer, [issuerA, issuerB]));
	}
});

it('one live issuer grant per person, client, resource and issuer', async () => {
	const tag = randomUUID();
	const [person] = await db
		.insert(staffUser)
		.values({ oidcSub: `sub-${tag}`, email: `${tag}@example.test`, name: 'Schema', role: 'admin' })
		.returning();
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: `https://client.test/${tag}`,
			host: 'client.test',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	const grant = (issuer: string | null) => ({
		staffUserId: person!.id,
		clientId: client!.id,
		clientHost: 'client.test',
		resource: 'https://tc.test/mcp',
		consentedRole: 'admin',
		issuer
	});
	try {
		const issuer = `https://issuer.test/${tag}`;
		const [first] = await db.insert(oauthGrant).values(grant(issuer)).returning();
		expect(await rejectionCause(db.insert(oauthGrant).values(grant(issuer)))).toMatch(
			/oauth_grant_live_issuer_uq/
		);
		await db.update(oauthGrant).set({ revokedAt: new Date() }).where(eq(oauthGrant.id, first!.id));
		await db.insert(oauthGrant).values(grant(issuer));
		// Consent grants (no issuer) stay outside the index.
		await db.insert(oauthGrant).values(grant(null));
		await db.insert(oauthGrant).values(grant(null));
	} finally {
		await db.delete(oauthGrant).where(eq(oauthGrant.staffUserId, person!.id));
		await db.delete(oauthClient).where(eq(oauthClient.id, client!.id));
		await db.delete(staffUser).where(eq(staffUser.id, person!.id));
	}
});
