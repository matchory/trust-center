import { isHttpError, type RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * `requireToken` reaches for `getDb()`, a lazy singleton that reads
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

// Every token this file mints, and the limiter bucket each one owns. The suite
// shares one database and other files (`nda-delivery.test.ts`) delete
// `api_token` unscoped, so a row left here becomes a foreign-key failure in a
// file that has nothing to do with this one — the pattern `facts.test.ts`
// documents. The rate_limit rows go too: they are keyed by token id, so a
// leftover is dead weight rather than a hazard, but the retention sweep is the
// only other thing that would ever remove them.
const createdTokenIds: string[] = [];

afterAll(async () => {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const { apiToken, rateLimit } = await import('../../src/lib/server/db/schema');

	if (createdTokenIds.length === 0) return;

	const db = getDb();
	await db.delete(rateLimit).where(
		inArray(
			rateLimit.key,
			createdTokenIds.map((id) => rateLimitKey('api', id))
		)
	);
	await db.delete(apiToken).where(inArray(apiToken.id, createdTokenIds));
});

/** A `facts:write`-only token, so `activity:read` is the capability it lacks. */
async function seedToken(): Promise<{ id: string; credential: string }> {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { createToken } = await import('../../src/lib/server/api/tokens');

	const db = getDb();
	const created = await createToken(db, {
		name: `guard-${randomUUID().slice(0, 8)}`,
		capabilities: ['facts:write'],
		labelIds: [],
		expiresAt: null,
		staffId: await seedStaff(db)
	});

	createdTokenIds.push(created.id);
	return { id: created.id, credential: created.token };
}

function eventFor(credential: string) {
	return {
		...fakeRequestEvent({
			params: {},
			headers: { authorization: `Bearer ${credential}` }
		}),
		// The 429's `Retry-After`; see `apiEvent` below for why a no-op.
		setHeaders: () => {}
	};
}

// Spec §3.6 as amended: the slot is consumed immediately after `resolveToken`,
// so the budget counts authenticated calls and not accepted ones. Shipped the
// other way round, a token calling a route outside its capabilities was
// throttled by nothing at all.
describe('rate limiting precedes the capability check', () => {
	it('charges a call the capability check goes on to refuse', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { requireToken } = await import('../../src/lib/server/api/guard');
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { rateLimit } = await import('../../src/lib/server/db/schema');

		const token = await seedToken();

		await expect(requireToken(eventFor(token.credential), 'activity:read')).rejects.toMatchObject({
			status: 403
		});

		const [row] = await getDb()
			.select({ count: rateLimit.count })
			.from(rateLimit)
			.where(eq(rateLimit.key, rateLimitKey('api', token.id)));

		expect(row?.count).toBe(1);
	});

	it('answers 429 rather than 403 once an exhausted token asks for what it may not have', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { requireToken } = await import('../../src/lib/server/api/guard');
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { rateLimit } = await import('../../src/lib/server/db/schema');

		const token = await seedToken();

		// The window seeded at the budget rather than driven there by 120 real
		// calls: the limit is `consumeRateLimit`'s own contract, already covered
		// in `ratelimit.test.ts`, and what this file is about is the order.
		await getDb()
			.insert(rateLimit)
			.values({ key: rateLimitKey('api', token.id), windowStart: sql`now()`, count: 120 });

		await expect(requireToken(eventFor(token.credential), 'activity:read')).rejects.toMatchObject({
			status: 429
		});
	});

	it('still refuses an unusable credential before charging anybody', async () => {
		const { requireToken } = await import('../../src/lib/server/api/guard');

		// No identity to charge: the bucket is keyed by token, so a credential
		// that resolves to nothing cannot consume a slot (backlog RATE-PREAUTH).
		await expect(requireToken(eventFor('not-a-token'), 'facts:write')).rejects.toMatchObject({
			status: 401
		});
	});
});

/**
 * A `RequestEvent` complete enough for both `handle` and an `/api/v1` handler:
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
		// The guard's `Retry-After` on a 429. A no-op: the framework applies it
		// after `resolve`, which `throughHooks` stands in for, so it is proved
		// over HTTP in `tests/e2e/api.spec.ts` rather than here.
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

// Spec §2: every `/api/v1` response is uncacheable, rejections included
// (backlog NO-STORE-4XX). The handlers cannot carry that themselves — the
// response for a thrown `error()` is built by the framework, past the point any
// handler runs — so `hooks.server.ts` stamps it after `resolve` returns.
describe('a refused call is uncacheable too', () => {
	it('stamps no-store on the 401 the framework builds', async () => {
		const facts = await import('../../src/routes/api/v1/facts/+server');

		const response = await throughHooks(
			'/api/v1/facts',
			'/api/v1/facts',
			null,
			facts.GET as (event: RequestEvent) => Promise<Response>
		);

		expect(response.status).toBe(401);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('stamps no-store on the 403 the framework builds', async () => {
		const activity = await import('../../src/routes/api/v1/activity/+server');
		const token = await seedToken();

		// `facts:write` only, so `activity:read` is the capability it lacks.
		const response = await throughHooks(
			'/api/v1/activity',
			'/api/v1/activity',
			token.credential,
			activity.GET as (event: RequestEvent) => Promise<Response>
		);

		expect(response.status).toBe(403);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('stamps no-store on the 429 the framework builds', async () => {
		const { getDb } = await import('../../src/lib/server/db/instance');
		const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
		const { rateLimit } = await import('../../src/lib/server/db/schema');
		const facts = await import('../../src/routes/api/v1/facts/+server');

		const token = await seedToken();

		// Seeded at the budget rather than driven there by 120 real calls, as
		// the ordering tests above do.
		await getDb()
			.insert(rateLimit)
			.values({ key: rateLimitKey('api', token.id), windowStart: sql`now()`, count: 120 });

		const response = await throughHooks(
			'/api/v1/facts',
			'/api/v1/facts',
			token.credential,
			facts.GET as (event: RequestEvent) => Promise<Response>
		);

		expect(response.status).toBe(429);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('leaves a response that already declared its own caching alone', async () => {
		// The success path attaches API_HEADERS itself; the stamp must not
		// second-guess a handler that spoke.
		const response = await throughHooks('/api/v1/facts', '/api/v1/facts', null, async () =>
			Response.json({ ok: true }, { headers: { 'cache-control': 'no-store, max-age=0' } })
		);

		expect(response.headers.get('cache-control')).toBe('no-store, max-age=0');
	});

	it('does not reach the public document endpoint', async () => {
		// `/api/documents/{fileId}` is public-tier and outside the `/api/v1`
		// surface: it sets `no-store` on the path that has a body to protect,
		// and its caching is its own business. A predicate over `/api/**` would
		// also have caught `/api/branding/logo`, which is deliberately
		// `public, max-age=3600`. Probed with a 200, not a 404: every 404 that
		// declares nothing is made `no-store` by a floor of its own in `handle`.
		const response = await throughHooks(
			`/api/documents/${randomUUID()}`,
			'/api/documents/[fileId=uuid]',
			null,
			async () => new Response('%PDF-', { status: 200 })
		);

		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBeNull();
	});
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
