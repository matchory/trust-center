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

/**
 * The console's logo lookup (spec "Subprocessor logos"): a vendor's domain in,
 * the logo its own website declares out, for the editor to preview. Nothing is
 * stored here; the editor sends the bytes with its save, through
 * `subprocessors.set_logo`. Staff only, as every non-GET under `/admin` is
 * (the hook refuses one without a session, and the cross-site check runs
 * first); a contributor never reaches it (the console's default deny).
 *
 * It takes a domain and never a URL, so the person chooses a site and this
 * server chooses where on it to look (`fetchVendorLogo`). Not an operation:
 * it writes nothing, and an agent cannot reach it, which is the spec's
 * default for agents.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const body = (await request.json().catch(() => null)) as { domain?: unknown } | null;
	const domain = typeof body?.domain === 'string' ? parseDomain(body.domain) : null;
	if (!domain) return json({ reason: 'domain' }, { status: 400, headers: NO_STORE });

	// Counted before the lookup, as every attempt is: a refused one still asked.
	const limit = await consumeRateLimit(getDb(), {
		key: rateLimitKey('subprocessor-logo', locals.staff!.id),
		limit: LOGO_FETCH_LIMIT,
		windowSeconds: LOGO_FETCH_WINDOW_SECONDS
	});
	if (!limit.allowed) {
		return json(
			{ reason: 'rate-limited' },
			{
				status: 429,
				headers: { ...NO_STORE, 'retry-after': String(limit.retryAfterSeconds) }
			}
		);
	}

	const { logo, ...missing } = await fetchVendorLogo(domain);
	if (!logo) {
		// "None found" only of a site that answered; one that never did gets a
		// sentence that does not claim to know what it holds.
		return 'reason' in missing && missing.reason === 'none'
			? json({ reason: 'not-found' }, { status: 404, headers: NO_STORE })
			: json({ reason: 'failed' }, { status: 502, headers: NO_STORE });
	}

	return new Response(new Uint8Array(logo.bytes), {
		headers: {
			...NO_STORE,
			'content-type': logo.contentType,
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
};

const NO_STORE = { 'cache-control': 'no-store' };
