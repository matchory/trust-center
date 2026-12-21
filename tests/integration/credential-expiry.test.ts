import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGrant as createAccessGrant, mayDownload } from '../../src/lib/server/access/grants';
import { createStaffSession, validateStaffSession } from '../../src/lib/server/auth/session';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	document,
	documentCategory,
	magicLink,
	oauthClient,
	oauthGrant,
	oauthToken,
	pendingAction,
	rateLimit,
	requester,
	requesterSession,
	servicePrincipal,
	servicePrincipalCredential,
	servicePrincipalToken,
	staffSession,
	staffUser
} from '../../src/lib/server/db/schema';
import { consumeMagicLink, issueMagicLink } from '../../src/lib/server/identity/magic-link';
import {
	createRequesterSession,
	upsertRequester,
	validateRequesterSession
} from '../../src/lib/server/identity/requester';
import { OAuthError } from '../../src/lib/server/oauth/errors';
import { createGrant as createOAuthGrant } from '../../src/lib/server/oauth/grants';
import { exchangeCode, issueCode, refresh } from '../../src/lib/server/oauth/tokens';
import { verifyAgentToken } from '../../src/lib/server/http/agent-auth';
import { OpError } from '../../src/lib/server/ops/errors';
import {
	confirmPendingAction,
	createPendingAction,
	listPendingActions
} from '../../src/lib/server/ops/pending';
import { rateLimitKey } from '../../src/lib/server/ratelimit';
import {
	addSecretCredential,
	createPrincipal
} from '../../src/lib/server/service-principals/store';
import { issuePrincipalToken } from '../../src/lib/server/service-principals/tokens';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';

// Each credential is refused past its expiry by the code that validates it, with the row still
// present: no cleanup job is relied on.

const BASE = 'https://trust.example.com';
const MCP = `${BASE}/mcp`;
const API = `${BASE}/api/v2`;
const REDIRECT = 'http://127.0.0.1:53682/callback';
const PAST = () => new Date(Date.now() - 60_000);
const IN_A_MONTH = () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

let db: Db;
let close: () => Promise<void>;
const staff: string[] = [];
const requesters: string[] = [];
const clients: string[] = [];
const oauthGrants: string[] = [];
const principals: string[] = [];
const apiClients: string[] = [];
const documents: string[] = [];
const categories: string[] = [];

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	// The refresh window's default comes from config.
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: BASE,
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	({ db, close } = createDb(url));
});

afterAll(async () => {
	if (oauthGrants.length > 0) {
		await db.delete(oauthToken).where(inArray(oauthToken.grantId, oauthGrants));
		await db.delete(pendingAction).where(inArray(pendingAction.grantId, oauthGrants));
		await db.delete(oauthGrant).where(inArray(oauthGrant.id, oauthGrants));
	}
	if (clients.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.id, clients));
	if (principals.length > 0) {
		await db
			.delete(servicePrincipalToken)
			.where(inArray(servicePrincipalToken.principalId, principals));
		await db
			.delete(servicePrincipalCredential)
			.where(inArray(servicePrincipalCredential.principalId, principals));
		await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, principals));
		await db.delete(rateLimit).where(
			inArray(
				rateLimit.key,
				principals.map((id) => rateLimitKey('sp-refusal:access', id))
			)
		);
	}
	await deleteApiClients(db, apiClients);
	// Sessions, magic links and grants go with their requester.
	if (requesters.length > 0) await db.delete(requester).where(inArray(requester.id, requesters));
	if (documents.length > 0) await db.delete(document).where(inArray(document.id, documents));
	if (categories.length > 0) {
		await db.delete(documentCategory).where(inArray(documentCategory.id, categories));
	}
	if (staff.length > 0) await db.delete(staffUser).where(inArray(staffUser.id, staff));
	await close();
});

async function newStaff(): Promise<string> {
	const id = await seedStaff(db);
	staff.push(id);
	await db.update(staffUser).set({ lastLoginAt: new Date() }).where(eq(staffUser.id, id));
	return id;
}

async function newRequester(): Promise<string> {
	const { id } = await upsertRequester(db, {
		email: `expiry-${randomUUID()}@expiry.example`,
		name: 'Expiry Person',
		company: 'Expiry',
		locale: 'de'
	});
	requesters.push(id);
	return id;
}

async function newOAuthGrant(resource = MCP) {
	const staffId = await newStaff();
	const [client] = await db
		.insert(oauthClient)
		.values({
			clientIdUrl: `https://agent.example/oauth/client.json?${randomUUID()}`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning();
	clients.push(client!.id);
	const grantId = await createOAuthGrant(db, {
		staffId,
		clientId: client!.id,
		clientHost: 'agent.example',
		resource,
		consentedRole: 'admin'
	});
	oauthGrants.push(grantId);
	return { staffId, grantId, clientIdUrl: client!.clientIdUrl, resource };
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

async function code(grant: Awaited<ReturnType<typeof newOAuthGrant>>) {
	const codeVerifier = randomBytes(32).toString('base64url');
	const value = await issueCode(db, {
		grantId: grant.grantId,
		codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
		redirectUri: REDIRECT
	});
	const exchange = () =>
		exchangeCode(db, {
			code: value,
			codeVerifier,
			redirectUri: REDIRECT,
			clientIdUrl: grant.clientIdUrl,
			resource: grant.resource
		});
	return { value, exchange };
}

/** Lapses an OAuth code or token in place, as a row no sweep has reached. */
async function lapseOAuth(token: string) {
	const rows = await db
		.update(oauthToken)
		.set({ expiresAt: PAST() })
		.where(eq(oauthToken.tokenHash, digest(token)))
		.returning({ id: oauthToken.id });
	expect(rows).toHaveLength(1);
}

async function refusal(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof OAuthError) return `${error.code}: ${error.description}`;
		if (error instanceof OpError) return error.message;
		throw error;
	}
	throw new Error('accepted');
}

describe('a credential past its expiry, with no cleanup having run', () => {
	it('a staff session is refused', async () => {
		const staffUserId = await newStaff();
		const { token } = await createStaffSession(db, { staffUserId, ttlHours: 1 });
		expect(await validateStaffSession(db, token)).not.toBeNull();

		await db
			.update(staffSession)
			.set({ expiresAt: PAST() })
			.where(eq(staffSession.staffUserId, staffUserId));

		expect(await validateStaffSession(db, token)).toBeNull();
		expect(await db.$count(staffSession, eq(staffSession.staffUserId, staffUserId))).toBe(1);
	});

	it('a requester session is refused', async () => {
		const requesterId = await newRequester();
		const { token } = await createRequesterSession(db, { requesterId, ttlHours: 1 });
		expect(await validateRequesterSession(db, token)).not.toBeNull();

		await db
			.update(requesterSession)
			.set({ expiresAt: PAST() })
			.where(eq(requesterSession.requesterId, requesterId));

		expect(await validateRequesterSession(db, token)).toBeNull();
		expect(await db.$count(requesterSession, eq(requesterSession.requesterId, requesterId))).toBe(
			1
		);
	});

	it('a magic link is refused and stays unspent', async () => {
		const requesterId = await newRequester();
		const live = await issueMagicLink(db, { purpose: 'sign_in', ttlMinutes: 30, requesterId });
		expect(await consumeMagicLink(db, live.token, 'sign_in')).not.toBeNull();

		const lapsed = await issueMagicLink(db, { purpose: 'sign_in', ttlMinutes: 30, requesterId });
		await db
			.update(magicLink)
			.set({ expiresAt: PAST() })
			.where(and(eq(magicLink.requesterId, requesterId), eq(magicLink.purpose, 'sign_in')));

		expect(await consumeMagicLink(db, lapsed.token, 'sign_in')).toBeNull();
		expect(await db.$count(magicLink, eq(magicLink.requesterId, requesterId))).toBe(2);
	});

	it('an OAuth authorization code is refused', async () => {
		const grant = await newOAuthGrant();
		const live = await code(grant);
		await expect(live.exchange()).resolves.toMatchObject({ token_type: 'Bearer' });

		const lapsed = await code(grant);
		await lapseOAuth(lapsed.value);
		expect(await refusal(lapsed.exchange())).toBe('invalid_grant: code expired');
	});

	it('an OAuth access token is refused', async () => {
		const grant = await newOAuthGrant();
		const tokens = await (await code(grant)).exchange();
		await expect(verifyAgentToken(db, tokens.access_token, MCP)).resolves.toBeDefined();

		await lapseOAuth(tokens.access_token);
		expect(await refusal(verifyAgentToken(db, tokens.access_token, MCP))).toBe(
			'invalid_token: access token expired'
		);
	});

	it('an OAuth refresh token is refused', async () => {
		const grant = await newOAuthGrant();
		const first = await (await code(grant)).exchange();
		// Renewing once shows refresh works; the renewed refresh token is the one that lapses.
		const second = await refresh(db, {
			refreshToken: first.refresh_token,
			clientIdUrl: grant.clientIdUrl
		});

		await lapseOAuth(second.refresh_token);
		expect(
			await refusal(
				refresh(db, { refreshToken: second.refresh_token, clientIdUrl: grant.clientIdUrl })
			)
		).toBe('invalid_grant: refresh token expired');
	});

	describe('a service principal', () => {
		async function principalToken() {
			const byStaffId = await newStaff();
			const { id: principalId } = await createPrincipal(db, {
				name: 'Expiry sync',
				description: '',
				scopes: ['content:read'],
				labelIds: [],
				byStaffId
			});
			principals.push(principalId);
			const added = await addSecretCredential(db, {
				principalId,
				expiresAt: IN_A_MONTH(),
				byStaffId
			});
			if (typeof added !== 'object' || added === null) throw new Error('secret not added');
			const issued = await issuePrincipalToken(db, {
				principalId,
				credentialId: added.credentialId,
				scopes: ['content:read'],
				resource: API,
				now: new Date(),
				caller: { ip: '203.0.113.20', ua: 'test' }
			});
			await expect(verifyAgentToken(db, issued.access_token, API)).resolves.toBeDefined();
			return { principalId, credentialId: added.credentialId, token: issued.access_token };
		}

		it('access token is refused', async () => {
			const { principalId, token } = await principalToken();
			await db
				.update(servicePrincipalToken)
				.set({ expiresAt: PAST() })
				.where(eq(servicePrincipalToken.principalId, principalId));

			expect(await refusal(verifyAgentToken(db, token, API))).toBe(
				'invalid_token: access token expired'
			);
		});

		it('token is refused once its credential has expired', async () => {
			const { credentialId, token } = await principalToken();
			await db
				.update(servicePrincipalCredential)
				.set({ expiresAt: PAST() })
				.where(eq(servicePrincipalCredential.id, credentialId));

			expect(await refusal(verifyAgentToken(db, token, API))).toBe(
				'invalid_token: credential expired'
			);
		});
	});

	it('a static API secret is refused', async () => {
		const client = await createApiClient(db, {
			scopes: ['activity:read'],
			expiresAt: IN_A_MONTH(),
			staffId: await newStaff()
		});
		apiClients.push(client.principalId);
		await expect(verifyAgentToken(db, client.secret, API)).resolves.toMatchObject({
			principalId: client.principalId
		});

		await db
			.update(servicePrincipalCredential)
			.set({ expiresAt: PAST() })
			.where(eq(servicePrincipalCredential.id, client.credentialId));

		expect(await refusal(verifyAgentToken(db, client.secret, API))).toBe(
			'invalid_token: credential expired'
		);
	});

	it('a pending action is neither offered nor confirmable', async () => {
		const grant = await newOAuthGrant();
		const id = await db.transaction((tx) =>
			createPendingAction(tx as unknown as Db, {
				grantId: grant.grantId,
				operation: 'answers.update',
				input: {},
				description: 'Change something'
			})
		);
		const offered = async () =>
			(await listPendingActions(db, { staffId: grant.staffId })).map((row) => row.id);
		expect(await offered()).toContain(id);

		await db.update(pendingAction).set({ expiresAt: PAST() }).where(eq(pendingAction.id, id));

		expect(await offered()).not.toContain(id);
		expect(
			await refusal(confirmPendingAction(db, { id, staffId: grant.staffId, via: 'console' }))
		).toMatch(/^conflict: /);
		const [row] = await db.select().from(pendingAction).where(eq(pendingAction.id, id));
		expect(row?.decidedAt).toBeNull();
	});

	it('an access grant confers nothing', async () => {
		const [category] = await db
			.insert(documentCategory)
			.values({ slug: `expiry-${randomUUID()}` })
			.returning();
		categories.push(category!.id);
		const [doc] = await db
			.insert(document)
			.values({
				slug: `expiry-${randomUUID()}`,
				categoryId: category!.id,
				tier: 'request',
				status: 'published'
			})
			.returning();
		documents.push(doc!.id);
		const requesterId = await newRequester();
		const { grantId } = await createAccessGrant(db, {
			requesterId,
			requestId: null,
			documentIds: [doc!.id],
			tiers: [],
			groupIds: [],
			termDays: 30,
			expiresAt: IN_A_MONTH(),
			acceptanceDueAt: null
		});
		const locales = { locales: ['de', 'en'] };
		expect(await mayDownload(db, requesterId, doc!.id, locales)).toBe(true);

		await db.update(accessGrant).set({ expiresAt: PAST() }).where(eq(accessGrant.id, grantId));

		expect(await mayDownload(db, requesterId, doc!.id, locales)).toBe(false);
	});
});
