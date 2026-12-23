import { json } from '@sveltejs/kit';
import {
	fetchVendorLogo,
	LOGO_FETCH_LIMIT,
	LOGO_FETCH_WINDOW_SECONDS
} from '#lib/server/content/vendor-logo.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { parseDomain } from '#lib/server/domain.ts';
import { STORED_BYTES_CSP } from '#lib/server/http/stored-bytes.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

const refuse = (status: number, reason: string, headers: Record<string, string> = {}) =>
	json({ reason }, { status, headers: { ...NO_STORE, ...headers } });

/**
 * Takes a domain, never a URL: the caller must not choose what this server fetches. The hook
 * refuses a call with no staff session.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const body = (await request.json().catch(() => null)) as { domain?: unknown } | null;
	const domain = typeof body?.domain === 'string' ? parseDomain(body.domain) : null;
	if (!domain) return refuse(400, 'domain');

	const limit = await consumeRateLimit(getDb(), {
		key: rateLimitKey('subprocessor-logo', locals.staff!.id),
		limit: LOGO_FETCH_LIMIT,
		windowSeconds: LOGO_FETCH_WINDOW_SECONDS
	});
	if (!limit.allowed) {
		return refuse(429, 'rate-limited', { 'retry-after': String(limit.retryAfterSeconds) });
	}

	const { logo, reason } = await fetchVendorLogo(domain);
	if (!logo) return reason === 'none' ? refuse(404, 'not-found') : refuse(502, 'failed');

	return new Response(new Uint8Array(logo.bytes), {
		headers: {
			...NO_STORE,
			'content-type': logo.contentType,
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
};
