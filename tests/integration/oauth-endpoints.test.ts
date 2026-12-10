import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The authorization server's HTTP surface (operations spec §Identity and
 * OAuth), called as SvelteKit calls it. The client is seeded with a cached
 * metadata document, so nothing here fetches from the network; the fetch and
 * its guard are `oauth-clients.test.ts`'s.
 *
 * MCP_ENABLED is off in this file on purpose: the hooks must hide every one
 * of these paths, and the handlers are called directly beneath them.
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
		MCP_ENABLED: 'false',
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

describe('metadata', () => {
	it('metadata advertises S256 and metadata documents, no registration endpoint', async () => {
		const { GET } = await import('../../src/routes/.well-known/oauth-authorization-server/+server');
		const { status, body } = await outcome(GET(event('/.well-known/oauth-authorization-server')));

		expect(status).toBe(200);
		expect(body).toMatchObject({
			issuer: BASE,
			authorization_endpoint: `${BASE}/oauth/authorize`,
			token_endpoint: `${BASE}/oauth/token`,
			revocation_endpoint: `${BASE}/oauth/revoke`,
			response_types_supported: ['code'],
			grant_types_supported: ['authorization_code', 'refresh_token'],
			code_challenge_methods_supported: ['S256'],
			token_endpoint_auth_methods_supported: ['none'],
			client_id_metadata_document_supported: true
		});
		expect(body).not.toHaveProperty('registration_endpoint');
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

describe('/oauth/authorize', () => {
	async function authorize(query: string) {
		const { GET } = await import('../../src/routes/oauth/authorize/+server');
		return outcome(GET(event(`/oauth/authorize?${query}`)));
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
		const { GET } = await import('../../src/routes/oauth/authorize/+server');
		const { AUTHORIZE_LIMIT_PER_MINUTE } = await import('../../src/lib/server/oauth/authorize');
		const address = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
		const call = () => outcome(GET(event(`/oauth/authorize?${authorizeQuery()}`, {}, address)));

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

describe('/oauth/token', () => {
	async function token(form: Record<string, string>) {
		const { POST } = await import('../../src/routes/oauth/token/+server');
		return outcome(
			POST(
				event('/oauth/token', {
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
			resource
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
		const { verifyAccessToken } = await import('../../src/lib/server/oauth/tokens');
		const { access_token } = body as { access_token: string };
		await expect(verifyAccessToken(db, access_token, `${BASE}/api/v2`)).resolves.toBeDefined();
		await expect(verifyAccessToken(db, access_token, `${BASE}/mcp`)).rejects.toMatchObject({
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

describe('/oauth/revoke', () => {
	it('revoke is idempotent and returns 200', async () => {
		const { POST } = await import('../../src/routes/oauth/revoke/+server');
		const call = () =>
			outcome(
				POST(
					event('/oauth/revoke', {
						method: 'POST',
						headers: { 'content-type': 'application/x-www-form-urlencoded' },
						body: new URLSearchParams({ token: 'tcr_nothing' }).toString()
					})
				)
			);
		expect((await call()).status).toBe(200);
		expect((await call()).status).toBe(200);
	});
});

describe('with MCP disabled', () => {
	it.each([
		'/oauth/authorize',
		'/oauth/token',
		'/oauth/revoke',
		'/.well-known/oauth-authorization-server',
		'/.well-known/oauth-protected-resource/mcp',
		'/.well-known/oauth-protected-resource/api/v2',
		'/mcp',
		'/api/v2/controls.list',
		'/api/v2/openapi.json',
		'/de/admin/oauth/consent'
	])('all oauth paths 404 when MCP is disabled: %s', async (path) => {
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
