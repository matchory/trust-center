import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';
import { dbModules } from '../helpers/ops';

const BASE = 'https://trust.example.com';
const MCP = `${BASE}/mcp`;
const REDIRECT = 'https://vertexaisearch.cloud.google.com/oauth-redirect';

beforeAll(async () => {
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
		API_ENABLED: 'true',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'oauth-registered-'))
	});
});

async function modules() {
	const { db, schema } = await dbModules();
	const registered = await import('../../src/lib/server/oauth/registered');
	const authorize = await import('../../src/lib/server/oauth/authorize');
	const clients = await import('../../src/lib/server/oauth/clients');
	const grants = await import('../../src/lib/server/oauth/grants');
	return { db, schema, registered, authorize, clients, grants };
}

const staff: string[] = [];
const registrations: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	const rows =
		registrations.length === 0
			? []
			: await db
					.select({ clientId: schema.oauthRegisteredClient.clientId })
					.from(schema.oauthRegisteredClient)
					.where(inArray(schema.oauthRegisteredClient.id, registrations));
	const clientIds = rows.map((row) => row.clientId);
	if (clientIds.length > 0) {
		const grants = await db
			.select({ id: schema.oauthGrant.id })
			.from(schema.oauthGrant)
			.where(inArray(schema.oauthGrant.clientId, clientIds));
		const ids = grants.map((grant) => grant.id);
		if (ids.length > 0) {
			await db.delete(schema.oauthToken).where(inArray(schema.oauthToken.grantId, ids));
			await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, ids));
		}
		await db
			.delete(schema.oauthRegisteredClient)
			.where(inArray(schema.oauthRegisteredClient.id, registrations));
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clientIds));
	}
	if (staff.length > 0) {
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	}
});

async function person(): Promise<string> {
	const { db, schema } = await modules();
	const id = await seedStaff(db);
	await db
		.update(schema.staffUser)
		.set({ lastLoginAt: new Date() })
		.where(eq(schema.staffUser.id, id));
	staff.push(id);
	return id;
}

async function register(redirectUri = REDIRECT) {
	const { db, registered } = await modules();
	const made = await registered.registerClient(db, {
		name: 'Gemini Enterprise',
		redirectUri,
		staffId: await person()
	});
	registrations.push(made.id);
	return made;
}

function query(clientId: string, overrides: Record<string, string> = {}) {
	return new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: REDIRECT,
		state: 'xyz',
		...overrides
	});
}

async function codeFor(clientId: string, overrides: Record<string, string> = {}) {
	const { db, authorize } = await modules();
	const request = await authorize.validateAuthorizeRequest(db, query(clientId, overrides));
	const staffId = await person();
	const code = await authorize.approveAuthorization(db, request, { staffId, role: 'approver' });
	return { code: code!, staffId, request };
}

let address = 0;

async function token(form: Record<string, string>, headers: Record<string, string> = {}) {
	const { POST } = await import('../../src/routes/auth/oauth/token/+server');
	const url = new URL(`${BASE}/auth/oauth/token`);
	const response = await POST({
		url,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
			body: new URLSearchParams(form)
		}),
		cookies: { get: () => undefined },
		locals: {} as App.Locals,
		route: { id: null },
		params: {},
		setHeaders: () => {},
		// An address of its own, so the cases do not share a secret-guessing allowance.
		getClientAddress: () => `198.51.100.${(address = (address % 250) + 1)}`
	} as unknown as RequestEvent as never);
	return {
		status: response.status,
		challenge: response.headers.get('www-authenticate'),
		body: (await response.json()) as Record<string, string>
	};
}

const basic = (clientId: string, secret: string) => ({
	authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`).toString('base64')}`
});

const exchange = (code: string) => ({
	grant_type: 'authorization_code',
	code,
	redirect_uri: REDIRECT
});

async function refusal(promise: Promise<unknown>) {
	return promise.then(
		() => null,
		(cause: { code: string; redirect: string | null }) => ({
			code: cause.code,
			redirected: cause.redirect !== null
		})
	);
}

describe('a registered client at the authorization endpoint', () => {
	it('needs neither PKCE nor a resource, and is given the MCP server', async () => {
		const { db, authorize } = await modules();
		const { clientId } = await register();
		const request = await authorize.validateAuthorizeRequest(db, query(clientId));
		expect(request).toMatchObject({
			codeChallenge: null,
			resource: MCP,
			client: { registered: true, name: 'Gemini Enterprise', host: new URL(REDIRECT).host }
		});
	});

	it('is refused another redirect address without being sent there', async () => {
		const { db, authorize } = await modules();
		const { clientId } = await register();
		expect(
			await refusal(
				authorize.validateAuthorizeRequest(
					db,
					query(clientId, { redirect_uri: `${REDIRECT}/other` })
				)
			)
		).toEqual({ code: 'invalid_request', redirected: false });
	});

	it('is refused the JSON API, and a challenge that is not S256', async () => {
		const { db, authorize } = await modules();
		const { clientId } = await register();
		expect(
			await refusal(
				authorize.validateAuthorizeRequest(db, query(clientId, { resource: `${BASE}/api/v2` }))
			)
		).toEqual({ code: 'invalid_target', redirected: true });
		expect(
			await refusal(
				authorize.validateAuthorizeRequest(
					db,
					query(clientId, { code_challenge: 'abc', code_challenge_method: 'plain' })
				)
			)
		).toEqual({ code: 'invalid_request', redirected: true });
	});
});

describe('a registered client at the token endpoint', () => {
	it('exchanges a code with its secret as HTTP Basic, and refreshes with it', async () => {
		const { clientId, secret } = await register();
		const { code } = await codeFor(clientId);

		const first = await token(exchange(code), basic(clientId, secret));
		expect(first.status).toBe(200);
		expect(first.body).toMatchObject({ token_type: 'Bearer' });

		const unauthenticated = await token({
			grant_type: 'refresh_token',
			refresh_token: first.body.refresh_token!,
			client_id: clientId
		});
		expect(unauthenticated).toMatchObject({ status: 401, body: { error: 'invalid_client' } });

		const renewed = await token(
			{ grant_type: 'refresh_token', refresh_token: first.body.refresh_token! },
			basic(clientId, secret)
		);
		expect(renewed.status).toBe(200);
	});

	it('exchanges a code with its secret in the body', async () => {
		const { clientId, secret } = await register();
		const { code } = await codeFor(clientId);
		const answer = await token({ ...exchange(code), client_id: clientId, client_secret: secret });
		expect(answer.status).toBe(200);
	});

	it('is refused without its secret or with a wrong one, and the code stays good', async () => {
		const { clientId, secret } = await register();
		const { code } = await codeFor(clientId);

		expect(await token({ ...exchange(code), client_id: clientId })).toMatchObject({
			status: 401,
			body: { error: 'invalid_client' }
		});
		const wrong = await token(exchange(code), basic(clientId, `${secret}x`));
		expect(wrong).toMatchObject({ status: 401, body: { error: 'invalid_client' } });
		expect(wrong.challenge).toBe('Basic realm="trust-center"');

		expect((await token(exchange(code), basic(clientId, secret))).status).toBe(200);
	});

	it("does not take another registered client's secret for its code", async () => {
		const mine = await register();
		const other = await register();
		const { code } = await codeFor(mine.clientId);
		expect(await token(exchange(code), basic(other.clientId, other.secret))).toMatchObject({
			status: 400,
			body: { error: 'invalid_grant' }
		});
	});

	it('gives nothing for a code or refresh token whose secret was not checked', async () => {
		const { db } = await modules();
		const tokens = await import('../../src/lib/server/oauth/tokens');
		const { clientId, secret } = await register();
		const { code } = await codeFor(clientId);
		const unchecked = { clientIdUrl: clientId };
		await expect(
			tokens.exchangeCode(db, { ...unchecked, code, codeVerifier: null, redirectUri: REDIRECT })
		).rejects.toMatchObject({ code: 'invalid_client' });

		const issued = await token(exchange(code), basic(clientId, secret));
		await expect(
			tokens.refresh(db, { ...unchecked, refreshToken: issued.body.refresh_token! })
		).rejects.toMatchObject({ code: 'invalid_client' });
	});

	it('holds a client to the PKCE challenge it sent', async () => {
		const { clientId, secret } = await register();
		const verifier = randomBytes(32).toString('base64url');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const pkce = { code_challenge: challenge, code_challenge_method: 'S256' };

		const without = await codeFor(clientId, pkce);
		expect(await token(exchange(without.code), basic(clientId, secret))).toMatchObject({
			status: 400,
			body: { error: 'invalid_grant' }
		});
		const withVerifier = await codeFor(clientId, pkce);
		expect(
			(
				await token(
					{ ...exchange(withVerifier.code), code_verifier: verifier },
					basic(clientId, secret)
				)
			).status
		).toBe(200);
	});

	it('refuses the earlier secret once it is replaced', async () => {
		const { db, registered } = await modules();
		const made = await register();
		const replaced = await registered.replaceClientSecret(db, {
			id: made.id,
			staffId: await person()
		});
		expect(replaced!.clientId).toBe(made.clientId);

		const { code } = await codeFor(made.clientId);
		expect((await token(exchange(code), basic(made.clientId, made.secret))).status).toBe(401);
		expect((await token(exchange(code), basic(made.clientId, replaced!.secret))).status).toBe(200);
	});
});

describe('a registered client and its redirect address', () => {
	it('cannot be connected through until it has one', async () => {
		const { db, registered, authorize } = await modules();
		const made = await registered.registerClient(db, {
			name: 'Copilot Studio',
			redirectUri: null,
			staffId: await person()
		});
		registrations.push(made.id);
		expect(await refusal(authorize.validateAuthorizeRequest(db, query(made.clientId)))).toEqual({
			code: 'invalid_request',
			redirected: false
		});

		expect(
			await registered.setClientRedirect(db, {
				id: made.id,
				redirectUri: REDIRECT,
				staffId: await person()
			})
		).toBe(true);
		const request = await authorize.validateAuthorizeRequest(db, query(made.clientId));
		expect(request.client).toMatchObject({
			host: new URL(REDIRECT).host,
			redirectUris: [REDIRECT]
		});
	});

	it('ends its connections when the address changes, and only then', async () => {
		const { db, schema, registered, grants } = await modules();
		const made = await register();
		const { code, staffId, request } = await codeFor(made.clientId);
		expect((await token(exchange(code), basic(made.clientId, made.secret))).status).toBe(200);
		const reason = async () =>
			(
				await db
					.select({ reason: schema.oauthGrant.revokedReason })
					.from(schema.oauthGrant)
					.where(eq(schema.oauthGrant.clientId, request.client.id))
			)[0]!.reason;

		await registered.setClientRedirect(db, { id: made.id, redirectUri: REDIRECT, staffId });
		expect(await reason()).toBeNull();

		await registered.setClientRedirect(db, {
			id: made.id,
			redirectUri: `${REDIRECT}/moved`,
			staffId
		});
		expect(await reason()).toBe('client_changed');
		expect(await grants.connectionBlocked(db, { staffId, clientId: request.client.id })).toBe(
			false
		);
	});
});

describe('deleting a registered client', () => {
	it('ends its connections, refuses new ones, and blocks nobody', async () => {
		const { db, schema, registered, authorize, grants, clients } = await modules();
		const made = await register();
		const { code, staffId, request } = await codeFor(made.clientId);
		const tokens = await token(exchange(code), basic(made.clientId, made.secret));

		expect(await registered.deleteRegisteredClient(db, { id: made.id, staffId })).toBe(true);
		expect(await registered.deleteRegisteredClient(db, { id: made.id, staffId })).toBe(false);

		const [grant] = await db
			.select({ revokedAt: schema.oauthGrant.revokedAt, reason: schema.oauthGrant.revokedReason })
			.from(schema.oauthGrant)
			.where(eq(schema.oauthGrant.clientId, request.client.id));
		expect(grant).toMatchObject({ reason: 'client_deleted' });
		expect(grant!.revokedAt).not.toBeNull();
		expect(await grants.connectionBlocked(db, { staffId, clientId: request.client.id })).toBe(
			false
		);

		expect(
			(
				await token(
					{ grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token! },
					basic(made.clientId, made.secret)
				)
			).status
		).toBe(401);
		expect(await refusal(authorize.validateAuthorizeRequest(db, query(made.clientId)))).toEqual({
			code: 'invalid_client',
			redirected: false
		});
		expect(await registered.listRegisteredClients(db)).not.toContainEqual(
			expect.objectContaining({ id: made.id })
		);

		await db
			.update(schema.oauthClient)
			.set({ fetchedAt: new Date(Date.now() - 48 * 3_600_000) })
			.where(eq(schema.oauthClient.id, request.client.id));
		await clients.sweepUnusedClients(db);
		expect(
			await db
				.select({ id: schema.oauthClient.id })
				.from(schema.oauthClient)
				.where(eq(schema.oauthClient.id, request.client.id))
		).toHaveLength(1);
	});

	it('keeps a registered client nobody has connected through the sweep', async () => {
		const { db, schema, clients, registered } = await modules();
		const made = await register();
		const [row] = await db
			.select({ clientId: schema.oauthRegisteredClient.clientId })
			.from(schema.oauthRegisteredClient)
			.where(eq(schema.oauthRegisteredClient.id, made.id));
		await db
			.update(schema.oauthClient)
			.set({ fetchedAt: new Date(Date.now() - 48 * 3_600_000) })
			.where(eq(schema.oauthClient.id, row!.clientId));
		await clients.sweepUnusedClients(db);
		expect(await registered.listRegisteredClients(db)).toContainEqual(
			expect.objectContaining({ id: made.id, liveGrants: 0 })
		);
	});
});

describe('registering', () => {
	it('takes a plain https redirect address only', async () => {
		const { registered } = await modules();
		expect(registered.registeredRedirect(REDIRECT)).toBe(REDIRECT);
		for (const refused of [
			'http://vertexaisearch.cloud.google.com/oauth-redirect',
			'https://user@example.com/cb',
			'https://example.com/cb#fragment',
			'example.com/cb'
		]) {
			expect(registered.registeredRedirect(refused)).toBeNull();
		}
	});

	it('records who registered it, without the secret', async () => {
		const { db, schema } = await modules();
		const made = await register();
		const events = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'oauth_client.registered'),
					eq(schema.auditEvent.subjectId, made.id)
				)
			);
		expect(events).toEqual([
			{ meta: { name: 'Gemini Enterprise', clientHost: new URL(REDIRECT).host } }
		]);
		expect(made.secret).toMatch(/^tcs_/);
	});
});
