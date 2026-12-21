import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * What a sign-in means for a person's agents (operations spec §Identity and
 * OAuth): an agent outlives its person's last sign-in by a set number of days,
 * so only a sign-in that was let through may count as one, and a sign-in
 * refused because the person is gone ends what acts for them.
 *
 * The identity provider is the one thing replaced: `completeLogin` answers
 * with the claims each case sets.
 */
const BASE = 'https://trust.example.com';
let claims: Record<string, unknown> = {};

vi.mock('../../src/lib/server/auth/oidc', async (original) => ({
	...(await original<typeof import('../../src/lib/server/auth/oidc')>()),
	completeLogin: async () => claims
}));

/** Whether the assertion grant is offered, which a trusted issuer in config decides. */
let assertionGrant = true;
vi.mock('../../src/lib/server/oauth/enterprise', async (original) => ({
	...(await original<typeof import('../../src/lib/server/oauth/enterprise')>()),
	assertionGrantOffered: () => assertionGrant
}));

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: BASE,
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		MCP_ENABLED: 'true',
		AGENT_EMAIL_DOMAINS: 'fixture.example'
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

const staff: string[] = [];
const clients: string[] = [];
const LAST_WEEK = new Date(Date.now() - 6 * 86_400_000);
const ISS = `https://identity.anthropic.com/issuers/callback-${randomUUID()}`;

let key: { privateKey: CryptoKey; jwk: JWK };
beforeAll(async () => {
	const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
	key = { privateKey, jwk: { ...(await exportJWK(publicKey)), kid: 'callback', alg: 'ES256' } };
});

/** What Claude would get for this person now: an assertion exchanged at the token endpoint. */
async function claudeExchange(email: string) {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { exchangeAssertion } = await import('../../src/lib/server/oauth/enterprise');
	const { CLAUDE_CLIENT_ID } = await import('../../src/lib/server/oauth/assertion');
	const now = Math.floor(Date.now() / 1000);
	const assertion = await new SignJWT({
		iss: ISS,
		sub: 'callback-subject',
		aud: BASE,
		client_id: CLAUDE_CLIENT_ID,
		email,
		resource: `${BASE}/mcp`,
		iat: now,
		exp: now + 300,
		jti: randomUUID()
	})
		.setProtectedHeader({ alg: 'ES256', kid: 'callback', typ: 'oauth-id-jag+jwt' })
		.sign(key.privateKey);
	const claudeDocument = JSON.stringify({
		client_id: CLAUDE_CLIENT_ID,
		client_name: 'Claude',
		redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
		token_endpoint_auth_method: 'none'
	});
	try {
		await exchangeAssertion(getDb(), {
			assertion,
			clientIdUrl: CLAUDE_CLIENT_ID,
			keys: async () => ({ keys: [key.jwk] }),
			clientFetch: {
				fetchDocument: async () => ({
					status: 200,
					cacheControl: 'max-age=600',
					body: claudeDocument
				}),
				resolveHost: async () => ['160.79.104.10']
			},
			trustedIssuers: [ISS],
			emailDomains: ['fixture.example'],
			agentSignInMaxAgeDays: 7
		});
		return 'connected';
	} catch (error) {
		return error as { code: string; description: string };
	}
}

afterAll(async () => {
	const { db, schema } = await modules();
	if (staff.length === 0) return;
	const grants = (
		await db
			.select({ id: schema.oauthGrant.id })
			.from(schema.oauthGrant)
			.where(inArray(schema.oauthGrant.staffUserId, staff))
	).map((grant) => grant.id);
	if (grants.length > 0) {
		await db.delete(schema.oauthToken).where(inArray(schema.oauthToken.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	await db.delete(schema.oauthAssertionJti).where(eq(schema.oauthAssertionJti.issuer, ISS));
	await db.delete(schema.scimUser).where(inArray(schema.scimUser.staffUserId, staff));
	await db.delete(schema.staffSession).where(inArray(schema.staffSession.staffUserId, staff));
	await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

/** A person who signed in six days ago and connected an agent. */
async function person(overrides: { disabledAt?: Date; email?: string } = {}) {
	const { db, schema } = await modules();
	const { createGrant } = await import('../../src/lib/server/oauth/grants');
	const sub = `sub-${randomUUID()}`;
	const username = `user-${randomUUID().slice(0, 8)}`;
	const [row] = await db
		.insert(schema.staffUser)
		.values({
			oidcSub: sub,
			email: `${username}@fixture.example`,
			name: 'A Person',
			role: 'admin',
			lastLoginAt: LAST_WEEK,
			...overrides
		})
		.returning();
	staff.push(row!.id);
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent.example/client.json?${randomUUID()}`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	clients.push(client!.id);
	const grantId = await createGrant(db, {
		staffId: row!.id,
		clientId: client!.id,
		clientHost: 'agent.example',
		resource: `${BASE}/mcp`,
		consentedRole: 'admin'
	});
	return { id: row!.id, sub, username, email: row!.email, grantId };
}

async function signIn(
	who: { sub: string; username: string; email: string },
	groups: string[] = ['trust-center-admins'],
	extra: Record<string, unknown> = {}
) {
	claims = {
		sub: who.sub,
		email: who.email,
		name: 'A Person',
		groups,
		preferred_username: who.username,
		...extra
	};
	const { GET } = await import('../../src/routes/auth/sso/callback/+server');
	const url = new URL(`${BASE}/auth/sso/callback?code=x&state=present`);
	const set: string[] = [];
	try {
		await GET({
			url,
			request: new Request(url),
			cookies: { get: () => 'present', set: (name: string) => set.push(name), delete: () => {} },
			locals: { locale: 'de' },
			getClientAddress: () => '203.0.113.7'
		} as never);
		throw new Error('the callback answers by redirecting or refusing');
	} catch (thrown) {
		return { ...(thrown as { status: number; location?: string }), set };
	}
}

/** A refusal redirects to the failure page, which answers with the refusal's status. */
function refused(reason: string) {
	return { status: 303, location: `/de/auth/sso/failed?reason=${reason}` };
}

async function after(who: { id: string; grantId: string }) {
	const { db, schema } = await modules();
	const [user] = await db.select().from(schema.staffUser).where(eq(schema.staffUser.id, who.id));
	const [grant] = await db
		.select()
		.from(schema.oauthGrant)
		.where(eq(schema.oauthGrant.id, who.grantId));
	return { lastLoginAt: user!.lastLoginAt, revokedAt: grant!.revokedAt };
}

describe('the sign-in callback and a person’s agents', () => {
	it('a sign-in that is let through counts, and leaves the agent connected', async () => {
		const who = await person();

		const answer = await signIn(who);

		expect(answer).toMatchObject({ status: 303, location: '/de/admin' });
		const state = await after(who);
		expect(state.lastLoginAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
		expect(state.revokedAt).toBeNull();
	});

	it('a sign-in refused for a disabled person does not count as one', async () => {
		const who = await person({ disabledAt: new Date() });

		expect(await signIn(who)).toMatchObject(refused('disabled'));

		expect((await after(who)).lastLoginAt).toEqual(LAST_WEEK);
	});

	it('a sign-in refused for want of a sign-in name does not count as one', async () => {
		const { db, schema } = await modules();
		const who = await person();
		// Any SCIM record makes a sign-in name required.
		const [record] = await db
			.insert(schema.scimUser)
			.values({ userName: `someone-${randomUUID()}` })
			.returning();
		try {
			const answer = await signIn({ ...who, username: '' });

			expect(answer).toMatchObject(refused('no_username'));
			expect((await after(who)).lastLoginAt).toEqual(LAST_WEEK);
		} finally {
			await db.delete(schema.scimUser).where(eq(schema.scimUser.id, record!.id));
		}
	});

	// The row was never linked to its SCIM record, so the deactivation could not
	// disable it, and `disabled_at` is all a refresh and `/mcp` look at.
	it('a sign-in refused as deactivated ends the person’s agents, and does not count', async () => {
		const { db, schema } = await modules();
		const who = await person();
		await db.insert(schema.scimUser).values({ userName: who.username, active: false });

		expect(await signIn(who)).toMatchObject(refused('scim_inactive'));

		const state = await after(who);
		// Cleared, not kept: the sign-in window is what an assertion exchange
		// reads, and the last good sign-in must not keep it open.
		expect(state.lastLoginAt).toBeNull();
		expect(state.revokedAt).not.toBeNull();
		const events = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'oauth_grant.revoked'),
					eq(schema.auditEvent.subjectId, who.grantId)
				)
			);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorType: 'system',
			meta: { clientHost: 'agent.example', reason: 'scim_inactive' }
		});
	});

	// Removed from every group at the IdP: the sign-in is refused before any
	// row is written, but the row it would have written is the one the subject
	// already names, and its agents must not outlive the person's access.
	it('a sign-in refused for want of a role ends the person’s agents', async () => {
		const { db, schema } = await modules();
		const who = await person();
		const other = await person();

		expect(await signIn(who, ['somewhere-else'])).toMatchObject(refused('no_role'));

		expect((await after(who)).revokedAt).not.toBeNull();
		const events = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'oauth_grant.revoked'),
					eq(schema.auditEvent.subjectId, who.grantId)
				)
			);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			actorType: 'system',
			meta: { clientHost: 'agent.example', reason: 'no_role' }
		});
		expect((await after(other)).revokedAt).toBeNull();
	});

	it('a sign-in refused for want of a role ends the person’s console sessions too', async () => {
		const { db, schema } = await modules();
		const { createStaffSession } = await import('../../src/lib/server/auth/session');
		const who = await person();
		const other = await person();
		await createStaffSession(db, { staffUserId: who.id, ttlHours: 8 });
		await createStaffSession(db, { staffUserId: other.id, ttlHours: 8 });

		expect(await signIn(who, ['somewhere-else'])).toMatchObject(refused('no_role'));

		// A session left open would consent a new agent with the role the row
		// still holds, so the refusal ends it with the grants.
		const live = (id: string) =>
			db
				.select()
				.from(schema.staffSession)
				.where(and(eq(schema.staffSession.staffUserId, id), isNull(schema.staffSession.revokedAt)));
		expect(await live(other.id)).toHaveLength(1);
		expect(await live(who.id)).toHaveLength(0);
	});

	// `disabled_at` is not set by either refusal, so the sign-in window is the
	// only thing the exchange can find: it must be closed by the refusal.
	it('after a refusal for want of a role, Claude cannot connect the person', async () => {
		const who = await person();
		expect(await signIn(who, ['somewhere-else'])).toMatchObject(refused('no_role'));

		expect((await after(who)).lastLoginAt).toBeNull();
		expect(await claudeExchange(who.email)).toMatchObject({
			code: 'access_denied',
			description: 'sign in to the trust center to connect agents'
		});
	});

	it('after a refusal as deactivated, Claude cannot connect the person', async () => {
		const { db, schema } = await modules();
		const who = await person();
		await db.insert(schema.scimUser).values({ userName: who.username, active: false });
		expect(await signIn(who)).toMatchObject(refused('scim_inactive'));

		expect(await claudeExchange(who.email)).toMatchObject({
			code: 'access_denied',
			description: 'sign in to the trust center to connect agents'
		});
	});

	it('a sign-in refused for want of a role by someone never seen ends nothing', async () => {
		const who = await person();

		const answer = await signIn(
			{
				sub: `sub-${randomUUID()}`,
				username: 'nobody',
				email: `nobody-${randomUUID()}@fixture.example`
			},
			[]
		);

		expect(answer).toMatchObject(refused('no_role'));
		expect((await after(who)).revokedAt).toBeNull();
	});

	// The IdP issued a new subject for the same person, so no row has it. The
	// address finds the row an assertion exchange would find, and the refusal
	// closes it as it would have closed the row the subject named (backlog
	// `NO-ROLE-NEW-SUBJECT`).
	it('a sign-in refused for want of a role under a new subject ends the address’s agents', async () => {
		const { db, schema } = await modules();
		const { createStaffSession } = await import('../../src/lib/server/auth/session');
		const who = await person();
		const other = await person();
		await createStaffSession(db, { staffUserId: who.id, ttlHours: 8 });

		const answer = await signIn(
			{ sub: `sub-${randomUUID()}`, username: who.username, email: who.email.toUpperCase() },
			[]
		);

		expect(answer).toMatchObject(refused('no_role'));
		const state = await after(who);
		expect(state.revokedAt).not.toBeNull();
		expect(state.lastLoginAt).toBeNull();
		const live = await db
			.select()
			.from(schema.staffSession)
			.where(
				and(eq(schema.staffSession.staffUserId, who.id), isNull(schema.staffSession.revokedAt))
			);
		expect(live).toHaveLength(0);
		expect(await claudeExchange(who.email)).toMatchObject({
			code: 'access_denied',
			description: 'sign in to the trust center to connect agents'
		});
		// Nothing is written for the new subject, and nobody else is touched.
		const [row] = await db
			.select({ oidcSub: schema.staffUser.oidcSub })
			.from(schema.staffUser)
			.where(eq(schema.staffUser.id, who.id));
		expect(row!.oidcSub).toBe(who.sub);
		expect((await after(other)).revokedAt).toBeNull();
	});
	// A new subject is closed by address only on the exchange's own terms, and
	// only for an address the IdP does not mark as anything but verified: on an
	// IdP where a person edits their own address, one with no role could
	// otherwise end an admin's sessions and agents at will.
	describe('under a new subject, the address closes nothing', () => {
		async function refusedUnderNewSubject(
			who: { username: string; email: string },
			extra: Record<string, unknown> = {}
		) {
			return signIn(
				{ sub: `sub-${randomUUID()}`, username: who.username, email: who.email },
				[],
				extra
			);
		}

		it('when the IdP marks the address unverified', async () => {
			const who = await person();
			expect(await refusedUnderNewSubject(who, { email_verified: false })).toMatchObject(
				refused('no_role')
			);
			expect((await after(who)).revokedAt).toBeNull();
		});

		it('when the IdP says anything but true about it', async () => {
			const who = await person();
			expect(await refusedUnderNewSubject(who, { email_verified: 'true' })).toMatchObject(
				refused('no_role')
			);
			expect((await after(who)).revokedAt).toBeNull();
		});

		it('when the address is outside the exchange’s domains', async () => {
			const who = await person({ email: `outside-${randomUUID()}@elsewhere.example` });
			expect(await refusedUnderNewSubject(who)).toMatchObject(refused('no_role'));
			expect((await after(who)).revokedAt).toBeNull();
		});

		it('when the address is not plain ASCII', async () => {
			// U+212A lowercases to `k` under Unicode rules; the exchange refuses it.
			const who = await person({ email: `kelvin-${randomUUID()}@fixture.example` });
			const lookalike = { ...who, email: who.email.replace('k', '\u212a') };
			expect(await refusedUnderNewSubject(lookalike)).toMatchObject(refused('no_role'));
			expect((await after(who)).revokedAt).toBeNull();
		});

		// The exchange connects nobody when two rows share the address, so there
		// is nothing it could have opened, and which row is the person's is a
		// guess this refusal does not make.
		it('when two rows share the address', async () => {
			const shared = `shared-${randomUUID()}@fixture.example`;
			const one = await person({ email: shared });
			const two = await person({ email: shared });
			expect(await refusedUnderNewSubject(one)).toMatchObject(refused('no_role'));
			expect((await after(one)).revokedAt).toBeNull();
			expect((await after(two)).revokedAt).toBeNull();
		});

		it('when the assertion grant is not offered', async () => {
			const who = await person();
			assertionGrant = false;
			try {
				expect(await refusedUnderNewSubject(who)).toMatchObject(refused('no_role'));
			} finally {
				assertionGrant = true;
			}
			expect((await after(who)).revokedAt).toBeNull();
		});
	});
});
