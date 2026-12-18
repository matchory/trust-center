import { error } from '@sveltejs/kit';
import { getConfig } from '../config';
import { getDb } from '../db/instance';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { resolveToken, touchToken } from './tokens';
import type { ApiCapability } from '../../api-types';
import type { ResolvedToken } from './tokens';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * Every `/api/v1` response carries these. `no-store` because the portal's
 * `/api` subtree is cacheable and an authenticated subtree must not inherit it
 * (spec §2).
 *
 * The handlers attach them to the responses they build themselves. A rejection
 * raised through SvelteKit's `error()` — every 4xx below — is built by the
 * framework, past the point any handler runs, so `hooks.server.ts` stamps them
 * onto it after `resolve` returns via `isApiV1Path` and `applyApiHeaders`.
 */
export const API_HEADERS: Record<string, string> = {
	'cache-control': 'no-store',
	'content-type': 'application/json'
};

/**
 * The `/api/v1` surface and nothing else.
 *
 * Matched on the path rather than `event.route.id` so an unmatched path under
 * the prefix is covered too — SvelteKit's 404 for one carries `route.id: null`,
 * which is precisely the response no per-route return can reach.
 *
 * Deliberately narrower than `/api`: `/api/branding/logo` answers
 * `public, max-age=3600` by design, and `/api/documents/{fileId}` sets its own
 * `no-store` on the path that has a body to protect. Neither is part of the
 * property spec §2 states, and stamping the pair would be changing the caching
 * of a public, cacheable endpoint to fix an authenticated one.
 */
export function isApiV1Path(pathname: string): boolean {
	return pathname === '/api/v1' || pathname.startsWith('/api/v1/');
}

/**
 * Adds each of `API_HEADERS` the response does not already carry.
 *
 * Additive rather than authoritative, for two reasons: a handler that set its
 * own value said something deliberate, and SvelteKit's error response already
 * names `application/json; charset=utf-8` — overwriting that would drop the
 * charset to restate the type.
 */
export function applyApiHeaders(headers: Headers): void {
	for (const [name, value] of Object.entries(API_HEADERS)) {
		if (!headers.has(name)) headers.set(name, value);
	}
}

/** `Bearer <credential>`, scheme case-insensitive, exactly one space, one token. */
export function bearerToken(header: string | null): string | null {
	if (!header) return null;

	const match = /^Bearer ([^ ]+)$/i.exec(header);
	return match ? match[1]! : null;
}

/**
 * A minute, fixed. Only the budget is an operator's to set: the window is what
 * "120 requests per minute" means in §3.6 and in the docs, and a settable one
 * would make the published unit depend on the deployment.
 */
const RATE_LIMIT_WINDOW_SECONDS = 60;

/**
 * Resolves the presented credential, consumes a rate limit slot and checks the
 * capability. Throws on every failure and returns only for a call that may
 * proceed.
 *
 * Called from the handlers rather than from `hooks.server.ts` (spec §2.1):
 * `hooks` resolves `staff` and `requester` on every request, and a third
 * identity there would put a token lookup on the critical path of every public
 * page load for the benefit of two routes.
 */
export async function requireToken(
	event: RequestEvent,
	capability: ApiCapability
): Promise<ResolvedToken> {
	const presented = bearerToken(event.request.headers.get('authorization'));
	// 401 with no detail: "malformed" and "unknown" are the same answer to a
	// caller, and separating them tells an attacker which lookups are real.
	if (!presented) error(401, 'unauthorized');

	const db = getDb();
	const token = await resolveToken(db, presented);
	if (!token) error(401, 'unauthorized');

	// Before the capability check, not after (spec §3.6, amended 2026-09-06).
	// The limit therefore counts *authenticated* calls rather than accepted
	// ones, which is what makes it a limit at all: a token that keeps calling a
	// route its capabilities do not cover was otherwise throttled by nothing,
	// and could spin an indexed lookup and a digest per request forever.
	//
	// The credential is resolved first regardless, because the bucket is keyed
	// by token: there is no identity to charge before `resolveToken` returns.
	const limit = await consumeRateLimit(db, {
		key: rateLimitKey('api', token.id),
		limit: getConfig().apiRateLimitPerMinute,
		windowSeconds: RATE_LIMIT_WINDOW_SECONDS
	});
	if (!limit.allowed) {
		// The header is what a client that backs off reads; IdP SCIM clients
		// follow it (issue #80). `error()` cannot carry headers, but the
		// framework applies `setHeaders` to every response `resolve` returns,
		// errors included: the 429 it builds here and the one `scim()` builds
		// from this rejection alike.
		event.setHeaders({ 'retry-after': String(limit.retryAfterSeconds) });
		error(429, `rate limited; retry after ${limit.retryAfterSeconds}s`);
	}

	// 403 rather than 401: the credential is good and the answer will not change
	// by presenting it again, which is what the two statuses are for.
	if (!token.capabilities.includes(capability)) error(403, 'forbidden');

	await touchToken(db, token.id);

	return token;
}
