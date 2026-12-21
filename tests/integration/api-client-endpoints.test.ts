import { isHttpError, type RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scope } from '../../src/lib/scopes';
import { createApiClient, deleteApiClients, type TestClient } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';

/**
 * The endpoints reach for `getDb()`, a lazy singleton that reads
 * `process.env` on first call — so the environment has to be complete before
 * the first call rather than before the import, and every module that reaches
 * one is imported dynamically below. `delivery-serve.test.ts` established this
 * shape; vitest runs integration files in isolated forks, so owning
 * `process.env` here affects no other file.
 */
beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

const createdClientIds: string[] = [];

afterAll(async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	await deleteApiClients(getDb(), createdClientIds);
});

async function seedClient(scopes: Scope[]): Promise<TestClient> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const db = getDb();
	const client = await createApiClient(db, { scopes, staffId: await seedStaff(db) });
	createdClientIds.push(client.principalId);
	return client;
}

/**
 * A `RequestEvent` complete enough for both `handle` and an `/api/v2` handler:
 * `handle` reads the url, `accept-language`, the two session cookies and
 * `route.id`, and the handlers read `authorization` and the search params.
 * `cookies.get` returning undefined skips both session lookups, as in
 * `tests/helpers/hooks.ts`.
 */
function apiEvent(pathname: string, credential: string | null, routeId: string) {
	const url = new URL(`https://trust.example.com${pathname}`);

	return {
		url,
		request: new Request(url, {
			headers: credential ? { authorization: `Bearer ${credential}` } : {}
		}),
		cookies: { get: () => undefined },
		locals: {} as App.Locals,
		route: { id: routeId },
		params: {},
		// Proved over HTTP in `tests/e2e/api.spec.ts`.
		setHeaders: () => {},
		getClientAddress: () => '203.0.113.7'
	} as unknown as RequestEvent;
}

/**
 * Drives the real `handle` around a real route handler. Only one link is a
 * stand-in: SvelteKit turns a thrown `error()` inside a `+server.ts` into a
 * JSON response itself, inside the `resolve` that `handle` is handed — so a
 * test that wants that response has to build it. The framework's own shape,
 * `{ message }` at the thrown status and no `cache-control` of any kind, is
 * exactly the precondition this suite is about.
 */
async function throughHooks(
	pathname: string,
	routeId: string,
	credential: string | null,
	handler: (event: RequestEvent) => Promise<Response>
): Promise<Response> {
	const { handle } = await import('../../src/hooks.server');

	const input: Parameters<Handle>[0] = {
		event: apiEvent(pathname, credential, routeId),
		resolve: async (event) => {
			try {
				return await handler(event as RequestEvent);
			} catch (cause) {
				if (!isHttpError(cause)) throw cause;
				return Response.json({ message: cause.body.message }, { status: cause.status });
			}
		}
	};

	return handle(input);
}

const activity = async (credential: string | null) => {
	const { GET } = await import('../../src/routes/api/v2/activity/+server');
	return throughHooks(
		'/api/v2/activity',
		'/api/v2/activity',
		credential,
		GET as (event: RequestEvent) => Promise<Response>
	);
};

/** The content API is off here, as it is by default: no environment above sets it. */
describe('the endpoints API clients alone may call', () => {
	it('answer a static secret with API_ENABLED off', async () => {
		const client = await seedClient(['activity:read']);

		const response = await activity(client.secret);

		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('refuse a missing and an unknown credential, uncached and without a dead metadata link', async () => {
		for (const credential of [null, 'tcb_unknown', 'tc_AAAAAAAA_' + 'A'.repeat(52)]) {
			const response = await activity(credential);
			expect(response.status, String(credential)).toBe(401);
			expect(response.headers.get('cache-control')).toBe('no-store');
			// Its resource metadata answers 404 while the content API is off.
			expect(response.headers.get('www-authenticate')).not.toContain('resource_metadata');
		}
	});

	it('refuse a client without the scope, naming it, and record the refusal', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { queryEvents } = await import('../../src/lib/server/audit');
		const client = await seedClient(['facts:write']);

		const response = await activity(client.secret);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ scope: 'activity:read' });
		expect(response.headers.get('www-authenticate')).toContain('scope="activity:read"');
		const [event] = await queryEvents(getDb(), {
			action: 'api_v2.call_refused',
			actorId: client.principalId
		});
		expect(event).toMatchObject({
			actorType: 'service',
			actorCredentialId: client.credentialId,
			meta: { operation: 'activity', scope: 'activity:read' }
		});
	});

	it('refuse a revoked secret and a disabled client on the next call', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { revokeCredential, setPrincipalDisabled } =
			await import('../../src/lib/server/service-principals/store');
		const db = getDb();
		const byStaffId = await seedStaff(db);

		const revoked = await seedClient(['activity:read']);
		await revokeCredential(db, { ...revoked, byStaffId });
		expect((await activity(revoked.secret)).status).toBe(401);

		const disabled = await seedClient(['activity:read']);
		await setPrincipalDisabled(db, { id: disabled.principalId, disabled: true, byStaffId });
		expect((await activity(disabled.secret)).status).toBe(401);
	});

	// Spec §3.6 as amended: the slot is consumed before the scope is checked, so a
	// client calling what it may not is throttled too.
	it('charge a call the scope check goes on to refuse, and throttle before refusing', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { rateLimit } = await import('../../src/lib/server/db/schema');
		const client = await seedClient(['facts:write']);
		const key = rateLimitKey('api2:service', client.principalId);

		expect((await activity(client.secret)).status).toBe(403);
		const [row] = await getDb().select().from(rateLimit).where(eq(rateLimit.key, key));
		expect(row?.count).toBe(1);

		// Seeded at the budget rather than driven there by 120 real calls.
		await getDb()
			.update(rateLimit)
			.set({ count: 120, windowStart: sql`now()` })
			.where(eq(rateLimit.key, key));
		const throttled = await activity(client.secret);
		expect(throttled.status).toBe(429);
		expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);
	});

	it('refuse a person’s agent, whatever its person may do', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { oauthClient } = await import('../../src/lib/server/db/schema');
		const { createGrant } = await import('../../src/lib/server/oauth/grants');
		const { issueCode, exchangeCode } = await import('../../src/lib/server/oauth/tokens');
		const db = getDb();
		const resource = 'https://trust.example.com/api/v2';
		const redirectUri = 'https://agent.example/cb';
		const verifier = 'v'.repeat(64);
		const clientIdUrl = `https://agent-${randomUUID().slice(0, 8)}.example/client.json`;
		const [client] = await db
			.insert(oauthClient)
			.values({
				clientIdUrl,
				host: 'agent.example',
				metadata: { client_id: clientIdUrl, redirect_uris: [redirectUri] },
				fetchedAt: new Date(),
				cacheUntil: new Date(Date.now() + 3_600_000)
			})
			.returning();
		const grantId = await createGrant(db, {
			staffId: await seedStaff(db),
			clientId: client!.id,
			clientHost: 'agent.example',
			resource,
			consentedRole: 'admin'
		});
		const code = await issueCode(db, {
			grantId,
			redirectUri,
			codeChallenge: createHash('sha256').update(verifier).digest('base64url')
		});
		const tokens = await exchangeCode(db, {
			code,
			codeVerifier: verifier,
			redirectUri,
			clientIdUrl,
			resource
		});

		const response = await activity(tokens.access_token);
		expect(response.status).toBe(403);
		expect((await response.json()).detail).toBe('only an API client may call this');
	});
});

it('a static secret opens no other resource', async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { verifyAgentToken } = await import('../../src/lib/server/http/agent-auth');
	const client = await seedClient(['content:read']);

	await expect(
		verifyAgentToken(getDb(), client.secret, 'https://trust.example.com/mcp')
	).rejects.toMatchObject({ description: 'resource differs from the token' });
});

it('a static secret is no client secret, and a client secret no bearer', async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { authenticateClient } =
		await import('../../src/lib/server/service-principals/client-auth');
	const { addSecretCredential, getPrincipal } =
		await import('../../src/lib/server/service-principals/store');
	const db = getDb();
	const client = await seedClient(['activity:read']);
	const principal = await getPrincipal(db, client.principalId);

	await expect(
		authenticateClient(
			db,
			{
				authorization: null,
				clientId: principal!.clientId,
				clientSecret: client.secret,
				clientAssertionType: null,
				clientAssertion: null,
				ip: '203.0.113.9'
			},
			{ issuer: 'https://trust.example.com' }
		)
	).rejects.toMatchObject({ code: 'invalid_client' });

	const added = await addSecretCredential(db, {
		principalId: client.principalId,
		expiresAt: null,
		byStaffId: await seedStaff(db)
	});
	if (added === null || added === 'limit') throw new Error('no second secret');
	expect((await activity(added.secret)).status).toBe(401);
});

it('the public document endpoint keeps its own caching', async () => {
	const response = await throughHooks(
		`/api/documents/${randomUUID()}`,
		'/api/documents/[fileId=uuid]',
		null,
		async () => new Response('%PDF-', { status: 200 })
	);

	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBeNull();
});

// Wherever it comes from, a 404 that declares nothing is never stored: a shared
// cache may otherwise keep one by heuristic, and an empty portal section that
// answered 404 would go on answering it after its first item is published.
describe('a 404 is never stored', () => {
	it('makes a 404 that declares nothing no-store', async () => {
		const response = await throughHooks(
			`/api/documents/${randomUUID()}`,
			'/api/documents/[fileId=uuid]',
			null,
			async () => Response.json({ message: 'Not found' }, { status: 404 })
		);

		expect(response.status).toBe(404);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('leaves a 404 that declared its own caching alone', async () => {
		const response = await throughHooks(
			`/api/documents/${randomUUID()}`,
			'/api/documents/[fileId=uuid]',
			null,
			async () =>
				new Response(null, { status: 404, headers: { 'cache-control': 'private, max-age=5' } })
		);

		expect(response.headers.get('cache-control')).toBe('private, max-age=5');
	});
});
