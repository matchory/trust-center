import { error, redirect } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	AUTHORIZE_LIMIT_PER_MINUTE,
	AuthorizeError,
	validateAuthorizeRequest
} from '#lib/server/oauth/authorize.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/**
 * The authorization endpoint (operations spec §Identity and OAuth). It checks
 * the request, then hands the person to the consent page in the console,
 * whose own guard signs them in first and brings them back. Unprefixed, like
 * every protocol endpoint, because a client builds this URL from metadata.
 */
export const GET: RequestHandler = async (event) => {
	const { url } = event;
	const limited = await consumeRateLimit(getDb(), {
		key: rateLimitKey('oauth-authorize:ip', limiterAddress(clientIp(event))),
		limit: AUTHORIZE_LIMIT_PER_MINUTE,
		windowSeconds: 60
	});
	if (!limited.allowed) {
		event.setHeaders({ 'retry-after': String(limited.retryAfterSeconds) });
		error(429, 'Too many requests');
	}

	try {
		await validateAuthorizeRequest(getDb(), url.searchParams);
	} catch (cause) {
		if (!(cause instanceof AuthorizeError)) throw cause;
		// Checked against the client's document before it was built (validateAuthorizeRequest).
		if (cause.redirect) redirect(303, cause.redirect, { external: true });
		error(400, `${cause.code}: ${cause.description}`);
	}
	redirect(303, `/${getConfig().defaultLocale}/admin/oauth/consent${url.search}`);
};
