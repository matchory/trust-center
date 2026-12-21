import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedStaff } from '../setup/fixtures';
import { CLAUDE_CLIENT_ID, MAX_ASSERTION_LENGTH } from '../../src/lib/server/oauth/assertion';

/**
 * The authorization server's HTTP surface (operations spec §Identity and
 * OAuth), called as SvelteKit calls it. The client is seeded with a cached
 * metadata document, so nothing here fetches from the network; the fetch and
 * its guard are `oauth-clients.test.ts`'s.
 *
 * Both agent switches are on here, because `agentResources()` lists only the
 * resources whose switch is on and the cases below ask for each. The hooks'
 * gate is `agent-surface.test.ts`'s and `origin.spec.ts`'s: the handlers are
 * called directly beneath it.
 */
const BASE = 'https://trust.example.com';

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
		// Required beside a trusted issuer, which `withIssuers` sets.
		AGENT_EMAIL_DOMAINS: 'example.com',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'oauth-endpoints-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

const clientIdUrl = `https://agent-${randomUUID().slice(0, 8)}.example/oauth/client.json`;
const REDIRECT = 'http://127.0.0.1:53682/callback';
const staff: string[] = [];
let clientRowId: string;

beforeAll(async () => {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl,
			host: new URL(clientIdUrl).host,
			metadata: { client_id: clientIdUrl, client_name: 'An Agent', redirect_uris: [REDIRECT] },
			fetchedAt: new Date(),
			cacheUntil: new Date(Date.now() + 3_600_000)
		})
		.returning();
	clientRowId = row!.id;
});

afterAll(async () => {
	const { db, schema } = await modules();
	const grants = await db
		.select({ id: schema.oauthGrant.id })
		.from(schema.oauthGrant)
		.where(eq(schema.oauthGrant.clientId, clientRowId));
	const ids = grants.map((grant) => grant.id);
	if (ids.length > 0) {
		await db.delete(schema.oauthToken).where(inArray(schema.oauthToken.grantId, ids));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, ids));
	}
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientRowId));
	if (staff.length > 0) {
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	}
});

function event(path: string, init: RequestInit = {}, address = '203.0.113.7') {
	const url = new URL(`${BASE}${path}`);
	return {
		url,
		request: new Request(url, init),
		cookies: { get: () => undefined },
		locals: {} as App.Locals,
		route: { id: null },
		params: {},
		setHeaders: () => {},
		getClientAddress: () => address
	} as unknown as RequestEvent as never;
}

async function outcome(promise: Promise<unknown> | unknown): Promise<{
	status: number;
	location?: string;
	body?: unknown;
}> {
	try {
		const response = (await promise) as Response;
		const text = await response.text();
		return {
			status: response.status,
			location: response.headers.get('location') ?? undefined,
			body: text ? JSON.parse(text) : undefined
		};
	} catch (thrown) {
		const value = thrown as { status: number; location?: string; body?: unknown };
		return { status: value.status, location: value.location, body: value.body };
	}
}

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

function authorizeQuery(overrides: Record<string, string | null> = {}) {
	const params = new URLSearchParams({
		response_type: 'code',
		client_id: clientIdUrl,
		redirect_uri: REDIRECT,
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state: 'xyz',
		resource: `${BASE}/mcp`
	});
	for (const [key, value] of Object.entries(overrides)) {
		if (value === null) params.delete(key);
		else params.set(key, value);
	}
	return params.toString();
}

const CLAUDE_ISSUER = 'https://identity.anthropic.com/issuers/test';
const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/**
 * Config is read once per process, so a case that needs a trusted issuer (or
 * none) sets the variable and re-imports the route under a fresh module graph.
 */
async function withIssuers<T>(issuers: string, run: () => Promise<T>): Promise<T> {
	const before = process.env.AGENT_TRUSTED_ISSUERS;
	process.env.AGENT_TRUSTED_ISSUERS = issuers;
	vi.resetModules();
	try {
		return await run();
	} finally {
		if (before === undefined) delete process.env.AGENT_TRUSTED_ISSUERS;
		else process.env.AGENT_TRUSTED_ISSUERS = before;
		vi.resetModules();
	}
}

/** As `withIssuers`: config is read once, so the switches are set before a fresh import. */
async function withSwitches<T>(mcp: string, api: string, run: () => Promise<T>): Promise<T> {
	const before = { mcp: process.env.MCP_ENABLED, api: process.env.API_ENABLED };
	process.env.MCP_ENABLED = mcp;
	process.env.API_ENABLED = api;
	vi.resetModules();
	try {
		return await run();
	} finally {
		process.env.MCP_ENABLED = before.mcp;
		process.env.API_ENABLED = before.api;
		vi.resetModules();
	}
}

describe('metadata', () => {
	it('metadata advertises S256 and metadata documents, no registration endpoint', async () => {
		const { GET } = await import('../../src/routes/.well-known/oauth-authorization-server/+server');
		const { status, body } = await outcome(GET(event('/.well-known/oauth-authorization-server')));

		expect(status).toBe(200);
		expect(body).toMatchObject({
			issuer: BASE,
			authorization_endpoint: `${BASE}/auth/oauth/authorize`,
			token_endpoint: `${BASE}/auth/oauth/token`,
			revocation_endpoint: `${BASE}/auth/oauth/revoke`,
			response_types_supported: ['code'],
			grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
			code_challenge_methods_supported: ['S256'],
			token_endpoint_auth_methods_supported: [
				'none',
				'client_secret_basic',
				'client_secret_post',
				'private_key_jwt'
			],
			token_endpoint_auth_signing_alg_values_supported: ['RS256', 'ES256', 'EdDSA'],
			scopes_supported: [
				'content:read',
				'content:write',
				'content:publish',
				'activity:read',
				'facts:write'
			],
			client_id_metadata_document_supported: true
		});
		expect(body).not.toHaveProperty('registration_endpoint');
	});

	it('metadata lists jwt-bearer only when an issuer is trusted', async () => {
		const grants = async (issuers: string) =>
			withIssuers(issuers, async () => {
				const { GET } =
					await import('../../src/routes/.well-known/oauth-authorization-server/+server');
				const { body } = await outcome(GET(event('/.well-known/oauth-authorization-server')));
				return (body as { grant_types_supported: string[] }).grant_types_supported;
			});
		expect(await grants('')).toEqual(['authorization_code', 'refresh_token', 'client_credentials']);
		expect(await grants(CLAUDE_ISSUER)).toEqual([
			'authorization_code',
			'refresh_token',
			'client_credentials',
			JWT_BEARER
		]);
	});

	it('metadata lists client credentials only while the JSON API is on', async () => {
		const body = await withSwitches('true', 'false', async () => {
			const { GET } =
				await import('../../src/routes/.well-known/oauth-authorization-server/+server');
			return (await outcome(GET(event('/.well-known/oauth-authorization-server')))).body;
		});
		expect(body).toMatchObject({
			grant_types_supported: ['authorization_code', 'refresh_token'],
			token_endpoint_auth_methods_supported: ['none']
		});
		expect(body).not.toHaveProperty('scopes_supported');
		expect(body).not.toHaveProperty('token_endpoint_auth_signing_alg_values_supported');
	});

	it('the MCP endpoint names this server as its authorization server', async () => {
		const { GET } =
			await import('../../src/routes/.well-known/oauth-protected-resource/mcp/+server');
		const { body } = await outcome(GET(event('/.well-known/oauth-protected-resource/mcp')));
		expect(body).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
	});

	it('the JSON API names this server as its authorization server', async () => {
		const { GET } =
			await import('../../src/routes/.well-known/oauth-protected-resource/api/v2/+server');
		const { body } = await outcome(GET(event('/.well-known/oauth-protected-resource/api/v2')));
		expect(body).toMatchObject({ resource: `${BASE}/api/v2`, authorization_servers: [BASE] });
	});
});

describe('/auth/oauth/authorize', () => {
	async function authorize(query: string) {
		const { GET } = await import('../../src/routes/auth/oauth/authorize/+server');
		return outcome(GET(event(`/auth/oauth/authorize?${query}`)));
	}

	it('a valid request goes on to the consent page in the console', async () => {
		const query = authorizeQuery();
		const { status, location } = await authorize(query);
		expect(status).toBe(303);
		expect(location).toBe(`/de/admin/oauth/consent?${query}`);
	});

	it('authorize without S256 is refused to the redirect, before consent', async () => {
		const { status, location } = await authorize(
			authorizeQuery({ code_challenge_method: 'plain' })
		);
		expect(status).toBe(303);
		const target = new URL(location!);
		expect(target.origin + target.pathname).toBe(REDIRECT);
		expect(target.searchParams.get('error')).toBe('invalid_request');
		expect(target.searchParams.get('state')).toBe('xyz');
		expect(target.searchParams.get('iss')).toBe(BASE);
	});

	it('authorize with a foreign resource is refused before consent', async () => {
		const { location } = await authorize(
			authorizeQuery({ resource: 'https://elsewhere.example/mcp' })
		);
		expect(new URL(location!).searchParams.get('error')).toBe('invalid_target');
	});

	it('the JSON API is a resource a client may ask for', async () => {
		const query = authorizeQuery({ resource: `${BASE}/api/v2` });
		const { status, location } = await authorize(query);
		expect(status).toBe(303);
		expect(location).toBe(`/de/admin/oauth/consent?${query}`);
	});

	it('the JSON API is not a resource while API_ENABLED is off', async () => {
		const { location } = await withSwitches('true', 'false', () =>
			authorize(authorizeQuery({ resource: `${BASE}/api/v2` }))
		);
		expect(new URL(location!).searchParams.get('error')).toBe('invalid_target');
	});

	// A grant names one resource; a token good at both would cost both when lost.
	it('authorize naming two resources is refused', async () => {
		const params = new URLSearchParams(authorizeQuery());
		params.append('resource', `${BASE}/api/v2`);
		const { location } = await authorize(params.toString());
		expect(new URL(location!).searchParams.get('error')).toBe('invalid_target');
	});

	// Unauthenticated, and each call can make this server fetch a document on a
	// stranger's behalf: an address gets a bounded number a minute.
	it('refuses an address past its per-minute allowance with 429', async () => {
		const { GET } = await import('../../src/routes/auth/oauth/authorize/+server');
		const { AUTHORIZE_LIMIT_PER_MINUTE } = await import('../../src/lib/server/oauth/authorize');
		const address = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
		const call = () =>
			outcome(GET(event(`/auth/oauth/authorize?${authorizeQuery()}`, {}, address)));

		for (let i = 0; i < AUTHORIZE_LIMIT_PER_MINUTE; i++) expect((await call()).status).toBe(303);
		expect((await call()).status).toBe(429);
	});

	it('an untrusted redirect is never sent the error', async () => {
		const { status, location } = await authorize(
			authorizeQuery({ redirect_uri: 'https://evil.example/callback' })
		);
		expect(status).toBe(400);
		expect(location).toBeUndefined();
	});
});

describe('/auth/oauth/token', () => {
	async function token(form: Record<string, string>) {
		const { POST } = await import('../../src/routes/auth/oauth/token/+server');
		return outcome(
			POST(
				event('/auth/oauth/token', {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams(form).toString()
				})
			)
		);
	}

	async function code(resource = `${BASE}/mcp`) {
		const { db, schema } = await modules();
		const { createGrant } = await import('../../src/lib/server/oauth/grants');
		const { issueCode } = await import('../../src/lib/server/oauth/tokens');
		const staffId = await seedStaff(db);
		staff.push(staffId);
		await db
			.update(schema.staffUser)
			.set({ lastLoginAt: new Date() })
			.where(eq(schema.staffUser.id, staffId));
		const grantId = await createGrant(db, {
			staffId,
			clientId: clientRowId,
			clientHost: new URL(clientIdUrl).host,
			resource,
			consentedRole: 'admin'
		});
		return issueCode(db, { grantId, codeChallenge: challenge, redirectUri: REDIRECT });
	}

	it('exchanges a code for tokens, never cached', async () => {
		const { status, body } = await token({
			grant_type: 'authorization_code',
			code: await code(),
			code_verifier: verifier,
			redirect_uri: REDIRECT,
			client_id: clientIdUrl,
			resource: `${BASE}/mcp`
		});
		expect(status).toBe(200);
		expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 900 });
	});

	// RFC 8707 §2.2 makes the parameter optional; a default of either resource
	// would refuse every client of the other.
	it('a code for the JSON API is exchanged without repeating its resource', async () => {
		const { status } = await token({
			grant_type: 'authorization_code',
			code: await code(`${BASE}/api/v2`),
			code_verifier: verifier,
			redirect_uri: REDIRECT,
			client_id: clientIdUrl
		});
		expect(status).toBe(200);
	});

	// The refresh path takes the same default, and a client that left it out of
	// the exchange will leave it out here too.
	it('a JSON API refresh token is redeemed without repeating its resource', async () => {
		const first = await token({
			grant_type: 'authorization_code',
			code: await code(`${BASE}/api/v2`),
			code_verifier: verifier,
			redirect_uri: REDIRECT,
			client_id: clientIdUrl
		});
		const { status, body } = await token({
			grant_type: 'refresh_token',
			refresh_token: (first.body as { refresh_token: string }).refresh_token,
			client_id: clientIdUrl
		});
		expect(status).toBe(200);

		const { db } = await modules();
		const { verifyAgentToken } = await import('../../src/lib/server/http/agent-auth');
		const { access_token } = body as { access_token: string };
		await expect(verifyAgentToken(db, access_token, `${BASE}/api/v2`)).resolves.toBeDefined();
		await expect(verifyAgentToken(db, access_token, `${BASE}/mcp`)).rejects.toMatchObject({
			code: 'invalid_token'
		});
	});

	it('a code is refused for a resource it was not issued for', async () => {
		expect(
			await token({
				grant_type: 'authorization_code',
				code: await code(`${BASE}/api/v2`),
				code_verifier: verifier,
				redirect_uri: REDIRECT,
				client_id: clientIdUrl,
				resource: `${BASE}/mcp`
			})
		).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
	});

	it('a token request naming two resources is refused, and spends nothing', async () => {
		const { POST } = await import('../../src/routes/auth/oauth/token/+server');
		const issued = await code(`${BASE}/api/v2`);
		const form = new URLSearchParams({
			grant_type: 'authorization_code',
			code: issued,
			code_verifier: verifier,
			redirect_uri: REDIRECT,
			client_id: clientIdUrl
		});
		form.append('resource', `${BASE}/api/v2`);
		form.append('resource', `${BASE}/mcp`);
		expect(
			await outcome(
				POST(
					event('/auth/oauth/token', {
						method: 'POST',
						headers: { 'content-type': 'application/x-www-form-urlencoded' },
						body: form.toString()
					})
				)
			)
		).toMatchObject({ status: 400, body: { error: 'invalid_target' } });

		// The code is still good for the request that names one.
		expect(
			await token({
				grant_type: 'authorization_code',
				code: issued,
				code_verifier: verifier,
				redirect_uri: REDIRECT,
				client_id: clientIdUrl
			})
		).toMatchObject({ status: 200 });
	});

	it('jwt-bearer without a trusted issuer is unsupported_grant_type', async () => {
		const { status, body } = await withIssuers('', () =>
			token({ grant_type: JWT_BEARER, assertion: 'a.b.c', client_id: CLAUDE_CLIENT_ID })
		);
		expect(status).toBe(400);
		expect(body).toMatchObject({ error: 'unsupported_grant_type' });
	});

	it('jwt-bearer without assertion or client_id is invalid_request', async () => {
		await withIssuers(CLAUDE_ISSUER, async () => {
			expect(await token({ grant_type: JWT_BEARER, client_id: CLAUDE_CLIENT_ID })).toMatchObject({
				status: 400,
				body: { error: 'invalid_request' }
			});
			expect(await token({ grant_type: JWT_BEARER, assertion: 'a.b.c' })).toMatchObject({
				status: 400,
				body: { error: 'invalid_request' }
			});
		});
	});

	// The bare 401 is the client credentials grant's alone: this grant has one
	// fixed client, so its reason gives nothing away and is the operator's only clue.
	it('jwt-bearer for another client is 400 invalid_client with its reason', async () => {
		await withIssuers(CLAUDE_ISSUER, async () => {
			expect(
				await token({ grant_type: JWT_BEARER, assertion: 'a.b.c', client_id: clientIdUrl })
			).toMatchObject({
				status: 400,
				body: { error: 'invalid_client', error_description: 'this grant is only for Claude' }
			});
		});
	});

	// Refused by the route, before the exchange decodes anything: the exchange's
	// own refusal of the same assertion is `invalid_grant`.
	it('an assertion over the length cap is invalid_request before it is read', async () => {
		await withIssuers(CLAUDE_ISSUER, async () => {
			const assertion = `${'a'.repeat(MAX_ASSERTION_LENGTH)}.b.c`;
			expect(
				await token({ grant_type: JWT_BEARER, assertion, client_id: CLAUDE_CLIENT_ID })
			).toMatchObject({
				status: 400,
				body: { error: 'invalid_request', error_description: 'assertion is too long' }
			});
		});
	});

	it('a refused assertion answers 400 with no-store and the OAuth error body', async () => {
		const response = await withIssuers(CLAUDE_ISSUER, async () => {
			const { POST } = await import('../../src/routes/auth/oauth/token/+server');
			return (await POST(
				event('/auth/oauth/token', {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({
						grant_type: JWT_BEARER,
						assertion: 'not-a-jwt',
						client_id: CLAUDE_CLIENT_ID
					}).toString()
				})
			)) as Response;
		});
		expect(response.status).toBe(400);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toMatchObject({ error: 'invalid_grant' });
	});

	it('token endpoint maps errors to RFC 6749 error bodies', async () => {
		expect(
			await token({
				grant_type: 'authorization_code',
				code: await code(),
				code_verifier: 'wrong',
				redirect_uri: REDIRECT,
				client_id: clientIdUrl,
				resource: `${BASE}/mcp`
			})
		).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
		expect(await token({ grant_type: 'password' })).toMatchObject({
			status: 400,
			body: { error: 'unsupported_grant_type' }
		});
		expect(await token({ grant_type: 'refresh_token', client_id: clientIdUrl })).toMatchObject({
			status: 400,
			body: { error: 'invalid_request' }
		});
	});
});

describe('/auth/oauth/token: client credentials', () => {
	const principals: string[] = [];
	const clientIds: string[] = [];
	// An address of this block's own, so its refusals spend no other case's allowance.
	const ADDRESS = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

	afterAll(async () => {
		const { db, schema } = await modules();
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		if (principals.length > 0) {
			await db
				.delete(schema.servicePrincipalToken)
				.where(inArray(schema.servicePrincipalToken.principalId, principals));
			await db
				.delete(schema.servicePrincipalCredential)
				.where(inArray(schema.servicePrincipalCredential.principalId, principals));
			await db
				.delete(schema.servicePrincipal)
				.where(inArray(schema.servicePrincipal.id, principals));
		}
		const keys = [
			rateLimitKey('sp-auth:ip', ADDRESS),
			...clientIds.map((id) => rateLimitKey('sp-auth:client', id)),
			...principals.map((id) => rateLimitKey('sp-issue:principal', id))
		];
		await db.delete(schema.rateLimit).where(inArray(schema.rateLimit.key, keys));
	});

	async function withSecret(scopes: ('content:read' | 'content:write')[] = ['content:read']) {
		const { db } = await modules();
		const { addSecretCredential, createPrincipal } =
			await import('../../src/lib/server/service-principals/store');
		const staffId = await seedStaff(db);
		const { id, clientId } = await createPrincipal(db, {
			name: 'CRM sync',
			description: '',
			scopes,
			labelIds: [],
			byStaffId: staffId
		});
		principals.push(id);
		clientIds.push(clientId);
		const added = await addSecretCredential(db, {
			principalId: id,
			expiresAt: null,
			byStaffId: staffId
		});
		if (typeof added !== 'object' || added === null) throw new Error('secret not added');
		return { id, clientId, secret: added.secret };
	}

	const basic = (id: string, secret: string) =>
		'Basic ' +
		Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64');

	async function post(form: Record<string, string>, headers: Record<string, string> = {}) {
		const { POST } = await import('../../src/routes/auth/oauth/token/+server');
		const response = (await POST(
			event(
				'/auth/oauth/token',
				{
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
					body: new URLSearchParams(form).toString()
				},
				ADDRESS
			)
		)) as Response;
		return {
			status: response.status,
			headers: response.headers,
			body: (await response.json()) as Record<string, unknown>
		};
	}

	const grant = (p: { clientId: string; secret: string }, extra: Record<string, string> = {}) => ({
		grant_type: 'client_credentials',
		client_id: p.clientId,
		client_secret: p.secret,
		resource: `${BASE}/api/v2`,
		...extra
	});

	it('issues a fifteen-minute bearer token with its scope and no refresh token', async () => {
		const p = await withSecret(['content:read', 'content:write']);
		const { status, headers, body } = await post(grant(p));
		expect(status).toBe(200);
		expect(headers.get('cache-control')).toBe('no-store');
		expect(body).toMatchObject({
			token_type: 'Bearer',
			expires_in: 900,
			scope: 'content:read content:write'
		});
		expect(body.access_token).toMatch(/^tct_/);
		expect(body).not.toHaveProperty('refresh_token');
	});

	it('authenticates by Basic as well, and narrows to the scope asked for', async () => {
		const p = await withSecret(['content:read', 'content:write']);
		const { status, body } = await post(
			{ grant_type: 'client_credentials', resource: `${BASE}/api/v2`, scope: 'content:read' },
			{ authorization: basic(p.clientId, p.secret) }
		);
		expect(status).toBe(200);
		expect(body).toMatchObject({ scope: 'content:read' });
	});

	it('is unsupported_grant_type while API_ENABLED is off', async () => {
		const p = await withSecret();
		const answer = await withSwitches('true', 'false', () => post(grant(p)));
		expect(answer.status).toBe(400);
		expect(answer.body.error).toBe('unsupported_grant_type');
		expect(answer.body.error_description).not.toContain('client_credentials');
	});

	it('requires the JSON API as the resource', async () => {
		const p = await withSecret();
		const withoutResource: Record<string, string> = grant(p);
		delete withoutResource.resource;
		expect((await post(withoutResource)).body.error).toBe('invalid_target');
		expect((await post(grant(p, { resource: `${BASE}/mcp` }))).body.error).toBe('invalid_target');
	});

	it('refuses a scope the principal does not hold, or that does not exist', async () => {
		const p = await withSecret(['content:read']);
		for (const scope of ['content:publish', 'settings:write', 'content:read content:write']) {
			const { status, body } = await post(grant(p, { scope }));
			expect(status).toBe(400);
			expect(body.error).toBe('invalid_scope');
			expect(body).not.toHaveProperty('access_token');
		}
	});

	it('answers a bad secret 401 invalid_client and nothing more', async () => {
		const p = await withSecret();
		const inBody = await post(grant(p, { client_secret: 'tcs_wrong' }));
		expect(inBody.status).toBe(401);
		expect(inBody.body).toEqual({ error: 'invalid_client' });
		expect(inBody.headers.get('cache-control')).toBe('no-store');
		expect(inBody.headers.get('www-authenticate')).toBeNull();

		const byBasic = await post(
			{ grant_type: 'client_credentials', resource: `${BASE}/api/v2` },
			{ authorization: basic(p.clientId, 'tcs_wrong') }
		);
		expect(byBasic.status).toBe(401);
		expect(byBasic.body).toEqual({ error: 'invalid_client' });
		expect(byBasic.headers.get('www-authenticate')).toBe('Basic realm="trust-center"');
	});

	it('refuses a principal its 61st token in an hour, and no other principal', async () => {
		const { db, schema } = await modules();
		const { consumeRateLimit, rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const p = await withSecret();
		const other = await withSecret();
		// Fifty-nine issued already: the sixtieth is the last the hour admits.
		await consumeRateLimit(db, {
			key: rateLimitKey('sp-issue:principal', p.id),
			limit: 60,
			windowSeconds: 3600,
			cost: 59
		});
		expect((await post(grant(p))).status).toBe(200);
		const rows = () =>
			db
				.select({ id: schema.servicePrincipalToken.id })
				.from(schema.servicePrincipalToken)
				.where(eq(schema.servicePrincipalToken.principalId, p.id));
		const events = () =>
			db
				.select({ seq: schema.auditEvent.seq })
				.from(schema.auditEvent)
				.where(
					and(
						eq(schema.auditEvent.action, 'service_principal.token_issued'),
						eq(schema.auditEvent.subjectId, p.id)
					)
				);
		const [tokensBefore, eventsBefore] = [(await rows()).length, (await events()).length];

		const refused = await post(grant(p));
		expect(refused.status).toBe(429);
		expect(refused.body).toEqual({
			error: 'invalid_request',
			error_description: 'too many tokens; reuse the access token until it expires'
		});
		expect(refused.headers.get('cache-control')).toBe('no-store');
		const retryAfter = Number(refused.headers.get('retry-after'));
		expect(retryAfter).toBeGreaterThan(0);
		expect(retryAfter).toBeLessThanOrEqual(3600);
		expect((await rows()).length).toBe(tokensBefore);
		expect((await events()).length).toBe(eventsBefore);

		expect((await post(grant(other))).status).toBe(200);
	});

	it('refuses a client authentication field given twice as invalid_request', async () => {
		const p = await withSecret();
		for (const name of ['client_secret', 'client_assertion', 'client_assertion_type']) {
			const body = new URLSearchParams(grant(p));
			// For the assertion fields, the only authentication offered: with the
			// secret beside them the request would be refused for carrying two.
			if (name !== 'client_secret') {
				body.delete('client_secret');
				body.append(name, 'first');
			}
			body.append(name, 'second');
			const { POST } = await import('../../src/routes/auth/oauth/token/+server');
			const response = (await POST(
				event(
					'/auth/oauth/token',
					{
						method: 'POST',
						headers: { 'content-type': 'application/x-www-form-urlencoded' },
						body: body.toString()
					},
					ADDRESS
				)
			)) as Response;
			expect(response.status, name).toBe(400);
			expect(await response.json(), name).toMatchObject({ error: 'invalid_request' });
		}
	});

	it('refuses two client authentications at once as invalid_request', async () => {
		const p = await withSecret();
		const { status, body } = await post(grant(p), { authorization: basic(p.clientId, p.secret) });
		expect(status).toBe(400);
		expect(body).toMatchObject({ error: 'invalid_request' });
		expect(body.error_description).toEqual(expect.any(String));
	});
});

describe('/auth/oauth/revoke', () => {
	it('revoke is idempotent and returns 200', async () => {
		const { POST } = await import('../../src/routes/auth/oauth/revoke/+server');
		const call = () =>
			outcome(
				POST(
					event('/auth/oauth/revoke', {
						method: 'POST',
						headers: { 'content-type': 'application/x-www-form-urlencoded' },
						body: new URLSearchParams({ token: 'tcr_nothing' }).toString()
					})
				)
			);
		expect((await call()).status).toBe(200);
		expect((await call()).status).toBe(200);
	});

	it('a body that is not a form revokes nothing and is still a 200', async () => {
		const { POST } = await import('../../src/routes/auth/oauth/revoke/+server');
		const { status } = await outcome(
			POST(
				event('/auth/oauth/revoke', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: '{"token":"tcr_nothing"}'
				})
			)
		);
		expect(status).toBe(200);
	});

	// RFC 7009 §2.2.1: a 200 tells the client its token is gone and it may
	// forget it. Said when the database could not be asked, that is a token
	// still live that nobody will revoke again.
	it('a fault is a 503, not a 200 that says the token is revoked', async () => {
		const { db } = await modules();
		const { POST } = await import('../../src/routes/auth/oauth/revoke/+server');
		const select = vi.spyOn(db, 'select').mockImplementationOnce(() => {
			throw new Error('connection lost');
		});
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const response = (await POST(
				event('/auth/oauth/revoke', {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({ token: 'tcr_nothing' }).toString()
				})
			)) as Response;

			expect(select).toHaveBeenCalledOnce();
			expect(response.status).toBe(503);
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(logged).toHaveBeenCalledOnce();
		} finally {
			select.mockRestore();
			logged.mockRestore();
		}
	});
});

/**
 * What the token and revocation endpoints leave in the audit log: a code
 * exchanged, tokens renewed, either refused, and a connection its client ended,
 * each with the address and client it came from. Refusals are recorded only
 * for a code or token this server issued, and a bounded number per grant, so
 * nobody without one can write to a log that cannot be pruned.
 */
describe('the audit trail of the token endpoints', () => {
	const UA = 'agent-cli/1.0';

	async function post(
		path: '/auth/oauth/token' | '/auth/oauth/revoke',
		form: Record<string, string>
	) {
		const { POST } = await import(`../../src/routes${path}/+server`);
		return outcome(
			POST(
				event(path, {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
					body: new URLSearchParams(form).toString()
				})
			)
		);
	}

	async function grantWithCode() {
		const { db, schema } = await modules();
		const { createGrant } = await import('../../src/lib/server/oauth/grants');
		const { issueCode } = await import('../../src/lib/server/oauth/tokens');
		const staffId = await seedStaff(db);
		staff.push(staffId);
		await db
			.update(schema.staffUser)
			.set({ lastLoginAt: new Date() })
			.where(eq(schema.staffUser.id, staffId));
		const grantId = await createGrant(db, {
			staffId,
			clientId: clientRowId,
			clientHost: new URL(clientIdUrl).host,
			resource: `${BASE}/mcp`,
			consentedRole: 'admin'
		});
		const code = await issueCode(db, { grantId, codeChallenge: challenge, redirectUri: REDIRECT });
		return { staffId, grantId, code };
	}

	const exchange = (code: string, overrides: Record<string, string> = {}) =>
		post('/auth/oauth/token', {
			grant_type: 'authorization_code',
			code,
			code_verifier: verifier,
			redirect_uri: REDIRECT,
			client_id: clientIdUrl,
			resource: `${BASE}/mcp`,
			...overrides
		});

	const renew = (refreshToken: string) =>
		post('/auth/oauth/token', {
			grant_type: 'refresh_token',
			refresh_token: refreshToken,
			client_id: clientIdUrl
		});

	async function events(grantId: string, action: string) {
		const { db, schema } = await modules();
		return db
			.select()
			.from(schema.auditEvent)
			.where(and(eq(schema.auditEvent.subjectId, grantId), eq(schema.auditEvent.action, action)));
	}

	it('records a code exchanged, as the person through their agent', async () => {
		const { staffId, grantId, code } = await grantWithCode();

		const { status, body } = await exchange(code);

		expect(status).toBe(200);
		const [recorded, ...rest] = await events(grantId, 'oauth_grant.code_exchanged');
		expect(rest).toHaveLength(0);
		expect(recorded).toMatchObject({
			actorType: 'staff',
			actorId: staffId,
			actorGrantId: grantId,
			actorClientHost: new URL(clientIdUrl).host,
			subjectType: 'oauth_grant',
			ip: '203.0.113.7',
			ua: UA,
			meta: { clientHost: new URL(clientIdUrl).host }
		});
		// Nothing a token could be read out of.
		const tokens = body as { access_token: string; refresh_token: string };
		const written = JSON.stringify({ ...recorded, seq: undefined });
		for (const secret of [code, tokens.access_token, tokens.refresh_token, verifier]) {
			expect(written).not.toContain(secret);
		}
	});

	it.each([
		['the wrong verifier', { code_verifier: 'wrong' }, 'wrong_verifier'],
		['another client', { client_id: 'https://other.example/client.json' }, 'wrong_client'],
		['another redirect', { redirect_uri: 'http://127.0.0.1:1/other' }, 'wrong_redirect']
	])('records a code exchange refused for %s', async (_name, overrides, reason) => {
		const { grantId, code } = await grantWithCode();

		expect(await exchange(code, overrides)).toMatchObject({ status: 400 });

		const recorded = await events(grantId, 'oauth_grant.code_exchange_refused');
		expect(recorded).toHaveLength(1);
		expect(recorded[0]).toMatchObject({
			actorType: 'system',
			actorId: null,
			ip: '203.0.113.7',
			ua: UA,
			meta: { clientHost: new URL(clientIdUrl).host, reason }
		});
		expect(await events(grantId, 'oauth_grant.code_exchanged')).toHaveLength(0);
	});

	it('records a spent code presented again, beside the revocation it causes', async () => {
		const { grantId, code } = await grantWithCode();
		expect((await exchange(code)).status).toBe(200);

		expect(await exchange(code)).toMatchObject({ status: 400 });

		expect(await events(grantId, 'oauth_grant.code_exchange_refused')).toMatchObject([
			{ meta: { reason: 'code_reused' } }
		]);
		expect(await events(grantId, 'oauth_grant.revoked')).toMatchObject([
			{ actorType: 'system', meta: { reason: 'code_reused' } }
		]);
	});

	it('records tokens renewed', async () => {
		const { staffId, grantId, code } = await grantWithCode();
		const first = (await exchange(code)).body as { refresh_token: string };

		expect((await renew(first.refresh_token)).status).toBe(200);

		expect(await events(grantId, 'oauth_grant.token_refreshed')).toMatchObject([
			{ actorType: 'staff', actorId: staffId, actorGrantId: grantId, ip: '203.0.113.7', ua: UA }
		]);
	});

	it.each([
		['a disabled person', { disabledAt: new Date() }, 'person_disabled'],
		[
			'a sign-in too long ago',
			{ lastLoginAt: new Date(Date.now() - 400 * 86_400_000) },
			'sign_in_lapsed'
		]
	])('records a renewal refused for %s', async (_name, change, reason) => {
		const { db, schema } = await modules();
		const { staffId, grantId, code } = await grantWithCode();
		const first = (await exchange(code)).body as { refresh_token: string };
		await db.update(schema.staffUser).set(change).where(eq(schema.staffUser.id, staffId));

		expect(await renew(first.refresh_token)).toMatchObject({ status: 400 });

		expect(await events(grantId, 'oauth_grant.refresh_refused')).toMatchObject([
			{ actorType: 'system', ip: '203.0.113.7', ua: UA, meta: { reason } }
		]);
		expect(await events(grantId, 'oauth_grant.token_refreshed')).toHaveLength(0);
	});

	// The grace period answers a spent token once more. Who was answered is
	// what an auditor asks if it was not the client, so the event carries where
	// the request came from, in its own columns and nowhere else.
	it('records the second set of a twice-used refresh token with where it was asked from', async () => {
		const { grantId, code } = await grantWithCode();
		const first = (await exchange(code)).body as { refresh_token: string };
		expect((await renew(first.refresh_token)).status).toBe(200);

		expect((await renew(first.refresh_token)).status).toBe(200);

		const recorded = await events(grantId, 'oauth_grant.refresh_reissued');
		expect(recorded).toMatchObject([{ actorType: 'system', ip: '203.0.113.7', ua: UA }]);
		expect(recorded[0]!.meta).toEqual({ clientHost: new URL(clientIdUrl).host });
	});

	// A third presentation is refused and the connection kept: a burst from one
	// client, most likely. Refused in silence it would be the one refusal of
	// this endpoint that leaves no trace.
	it('records a refresh token presented a third time inside the grace period', async () => {
		const { grantId, code } = await grantWithCode();
		const first = (await exchange(code)).body as { refresh_token: string };
		expect((await renew(first.refresh_token)).status).toBe(200);
		expect((await renew(first.refresh_token)).status).toBe(200);

		expect(await renew(first.refresh_token)).toMatchObject({
			status: 400,
			body: { error: 'invalid_grant' }
		});

		expect(await events(grantId, 'oauth_grant.refresh_refused')).toMatchObject([
			{
				actorType: 'system',
				ip: '203.0.113.7',
				ua: UA,
				meta: { reason: 'refresh_reused_in_grace' }
			}
		]);
		expect(await events(grantId, 'oauth_grant.revoked')).toHaveLength(0);
	});

	// A client that keeps retrying a refusal it will always get must not fill a
	// log that is never pruned.
	it('stops recording a grant’s refusals past five in an hour', async () => {
		const { grantId, code } = await grantWithCode();

		for (let i = 0; i < 7; i++) {
			expect(await exchange(code, { code_verifier: 'wrong' })).toMatchObject({ status: 400 });
		}

		expect(await events(grantId, 'oauth_grant.code_exchange_refused')).toHaveLength(5);
	});

	it('records nothing for a code this server never issued', async () => {
		const { db, schema } = await modules();
		const [before] = await db
			.select({ seq: schema.auditEvent.seq })
			.from(schema.auditEvent)
			.orderBy(desc(schema.auditEvent.seq))
			.limit(1);

		expect(await exchange('tcc_never-issued')).toMatchObject({
			status: 400,
			body: { error: 'invalid_grant' }
		});
		expect(await renew('tcr_never-issued')).toMatchObject({ status: 400 });

		const since = await db
			.select({ action: schema.auditEvent.action })
			.from(schema.auditEvent)
			.where(gt(schema.auditEvent.seq, before!.seq));
		expect(since.filter((row) => row.action.startsWith('oauth_grant.'))).toEqual([]);
	});

	it('records a connection ended by its client as the person through their agent', async () => {
		const { staffId, grantId, code } = await grantWithCode();
		const tokens = (await exchange(code)).body as { access_token: string };

		expect((await post('/auth/oauth/revoke', { token: tokens.access_token })).status).toBe(200);

		expect(await events(grantId, 'oauth_grant.revoked')).toMatchObject([
			{
				actorType: 'staff',
				actorId: staffId,
				actorGrantId: grantId,
				actorClientHost: new URL(clientIdUrl).host,
				ip: '203.0.113.7',
				ua: UA
			}
		]);
	});
});

describe('with both agent switches off', () => {
	it.each([
		'/auth/oauth/authorize',
		'/auth/oauth/token',
		'/auth/oauth/revoke',
		'/.well-known/oauth-authorization-server',
		'/.well-known/oauth-protected-resource/mcp',
		'/.well-known/oauth-protected-resource/api/v2',
		'/mcp',
		'/api/v2/controls',
		'/api/v2/openapi.json',
		'/de/admin/oauth/consent'
	])('every agent path 404s: %s', async (path) => {
		await withSwitches('false', 'false', async () => {
			const { handle } = await import('../../src/hooks.server');
			let resolved = false;
			const response = await handle({
				event: event(path),
				resolve: async () => {
					resolved = true;
					return new Response('reached');
				}
			} as Parameters<Handle>[0]);
			expect(response.status).toBe(404);
			expect(resolved).toBe(false);
		});
	});
});
