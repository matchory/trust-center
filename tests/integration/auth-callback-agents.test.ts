import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbModules } from '../helpers/ops';

const BASE = 'https://trust.example.com';
let claims: Record<string, unknown> = {};
let afterClaims: (() => Promise<unknown>) | null = null;

vi.mock('../../src/lib/server/auth/oidc', async (original) => ({
	...(await original<typeof import('../../src/lib/server/auth/oidc')>()),
	completeLogin: async () => {
		await afterClaims?.();
		return claims;
	}
}));

let beforeSession: (() => Promise<unknown>) | null = null;
vi.mock('../../src/lib/server/auth/session', async (original) => {
	const actual = await original<typeof import('../../src/lib/server/auth/session')>();
	return {
		...actual,
		createStaffSession: async (...args: Parameters<typeof actual.createStaffSession>) => {
			await beforeSession?.();
			return actual.createStaffSession(...args);
		}
	};
});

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
		SCIM_ENABLED: 'true',
		AGENT_EMAIL_DOMAINS: 'fixture.example'
	});
});

const staff: string[] = [];
const clients: string[] = [];
const LAST_WEEK = new Date(Date.now() - 6 * 86_400_000);
const ISS = `https://identity.anthropic.com/issuers/callback-${randomUUID()}`;

let key: { privateKey: CryptoKey; jwk: JWK };
beforeAll(async () => {
	const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
	key = { privateKey, jwk: { ...(await exportJWK(publicKey)), kid: 'callback', alg: 'ES256' } };
});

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
	const { db, schema } = await dbModules();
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

async function person(overrides: { disabledAt?: Date; email?: string } = {}) {
	const { db, schema } = await dbModules();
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

function refused(reason: string) {
	return { status: 303, location: `/de/auth/sso/failed?reason=${reason}` };
}

async function after(who: { id: string; grantId: string }) {
	const { db, schema } = await dbModules();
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
		const { db, schema } = await dbModules();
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

	it('a sign-in refused as deactivated ends the person’s agents, and does not count', async () => {
		const { db, schema } = await dbModules();
		const who = await person();
		await db.insert(schema.scimUser).values({ userName: who.username, active: false });

		expect(await signIn(who)).toMatchObject(refused('scim_inactive'));

		const state = await after(who);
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

	async function inAdminsGroup() {
		const { db, schema } = await dbModules();
		const who = await person();
		const [record] = await db
			.insert(schema.scimUser)
			.values({ userName: who.username })
			.returning();
		const [group] = await db
			.insert(schema.scimGroup)
			.values({ displayName: 'trust-center-admins' })
			.returning();
		await db.insert(schema.scimGroupMember).values({ groupId: group!.id, scimUserId: record!.id });
		const { deleteScimGroup } = await import('../../src/lib/server/scim/groups');
		const leave = () =>
			deleteScimGroup(db, group!.id, { secretId: randomUUID() }, { admin: 'trust-center-admins' });
		return { who, leave };
	}

	async function liveSessions(staffId: string) {
		const { db, schema } = await dbModules();
		return db
			.select()
			.from(schema.staffSession)
			.where(
				and(eq(schema.staffSession.staffUserId, staffId), isNull(schema.staffSession.revokedAt))
			);
	}

	it('a sign-in under way does not outlive a removal from the last group', async () => {
		const { who, leave } = await inAdminsGroup();
		let removal: Promise<void> | undefined;
		beforeSession = () => {
			removal = leave();
			// It finishes here, or waits for the sign-in.
			return Promise.race([removal, new Promise((resolve) => setTimeout(resolve, 1000))]);
		};
		try {
			await signIn(who);
		} finally {
			beforeSession = null;
		}
		await removal;

		expect(await liveSessions(who.id)).toEqual([]);
		expect((await after(who)).lastLoginAt).toBeNull();
	});

	it('a sign-in whose claims were read before a removal from the last group starts over', async () => {
		const { who, leave } = await inAdminsGroup();
		afterClaims = leave;
		try {
			expect(await signIn(who)).toMatchObject({
				status: 303,
				location: '/auth/sso/login?restarted=1'
			});
		} finally {
			afterClaims = null;
		}

		expect(await liveSessions(who.id)).toEqual([]);

		// The claims read since then count again.
		expect(await signIn(who)).toMatchObject({ location: '/de/admin' });
	});

	it('a sign-in starts over when the removal began before it and committed after its claims', async () => {
		const { db, schema } = await dbModules();
		const { who, leave } = await inAdminsGroup();
		const held = Promise.withResolvers<void>();
		const locked = Promise.withResolvers<void>();
		const holder = db.transaction(async (tx) => {
			await tx.execute(sql`LOCK TABLE ${schema.scimGroup} IN SHARE ROW EXCLUSIVE MODE`);
			locked.resolve();
			await held.promise;
		});
		await locked.promise;
		const leaving = leave();
		await vi.waitFor(async () => {
			const waiting = await db.execute(
				sql`SELECT 1 FROM pg_locks
					WHERE NOT granted AND relation = 'scim_group'::regclass
						AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
			);
			expect(waiting).toHaveLength(1);
		});
		afterClaims = async () => {
			held.resolve();
			await Promise.all([holder, leaving]);
		};
		try {
			expect(await signIn(who)).toMatchObject({ location: '/auth/sso/login?restarted=1' });
		} finally {
			afterClaims = null;
			held.resolve();
			await Promise.all([holder, leaving]);
		}
		expect(await liveSessions(who.id)).toEqual([]);
	});

	it('a sign-in refused for want of a role ends the person’s agents', async () => {
		const { db, schema } = await dbModules();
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
		const { db, schema } = await dbModules();
		const { createStaffSession } = await import('../../src/lib/server/auth/session');
		const who = await person();
		const other = await person();
		await createStaffSession(db, { staffUserId: who.id, ttlHours: 8 });
		await createStaffSession(db, { staffUserId: other.id, ttlHours: 8 });

		expect(await signIn(who, ['somewhere-else'])).toMatchObject(refused('no_role'));

		const live = (id: string) =>
			db
				.select()
				.from(schema.staffSession)
				.where(and(eq(schema.staffSession.staffUserId, id), isNull(schema.staffSession.revokedAt)));
		expect(await live(other.id)).toHaveLength(1);
		expect(await live(who.id)).toHaveLength(0);
	});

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
		const { db, schema } = await dbModules();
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

	it('a sign-in refused for want of a role under a new subject ends the address’s agents', async () => {
		const { db, schema } = await dbModules();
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
		const [row] = await db
			.select({ oidcSub: schema.staffUser.oidcSub })
			.from(schema.staffUser)
			.where(eq(schema.staffUser.id, who.id));
		expect(row!.oidcSub).toBe(who.sub);
		expect((await after(other)).revokedAt).toBeNull();
	});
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
