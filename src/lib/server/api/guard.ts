import { error } from '@sveltejs/kit';
import { getDb } from '../db/instance';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { resolveToken, touchToken } from './tokens';
import type { ApiCapability } from '../../api-types';
import type { ResolvedToken } from './tokens';
import type { RequestEvent } from '@sveltejs/kit';

/**
 * Every `/api/v1` response this module's callers build carries these.
 * `no-store` because the portal's `/api` subtree is cacheable and an
 * authenticated subtree must not inherit it (spec §2).
 *
 * A rejection raised through SvelteKit's `error()` — every 4xx below — is built
 * by the framework and carries none of them. Accepted rather than worked around
 * (spec §2, amended 2026-09-06): none of those status codes is heuristically
 * cacheable, so a shared cache stores none of them without being told to.
 */
export const API_HEADERS: Record<string, string> = {
	'cache-control': 'no-store',
	'content-type': 'application/json'
};

/** `Bearer <credential>`, scheme case-insensitive, exactly one space, one token. */
export function bearerToken(header: string | null): string | null {
	if (!header) return null;

	const match = /^Bearer ([^ ]+)$/i.exec(header);
	return match ? match[1]! : null;
}

const RATE_LIMIT = { limit: 120, windowSeconds: 60 };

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
		...RATE_LIMIT
	});
	if (!limit.allowed) {
		error(429, `rate limited; retry after ${limit.retryAfterSeconds}s`);
	}

	// 403 rather than 401: the credential is good and the answer will not change
	// by presenting it again, which is what the two statuses are for.
	if (!token.capabilities.includes(capability)) error(403, 'forbidden');

	await touchToken(db, token.id);

	return token;
}
