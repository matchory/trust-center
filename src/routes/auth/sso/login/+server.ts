import { redirect } from '@sveltejs/kit';
import { consolePath, safeReturnPath } from '#lib/server/auth/return-to.ts';
import {
	beginLogin,
	OIDC_RETURN_COOKIE,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	OIDC_FLOW_COOKIE_OPTIONS
} from '#lib/server/auth/oidc.ts';
import { signInFailedPath } from '#lib/server/auth/sign-in-failure.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/** Each start mints the cookies that let a callback spend this client's allowance at the IdP. */
const STARTS_PER_ADDRESS = 30;
const WINDOW_SECONDS = 600;
const FLOW_SECONDS = 600;
/** Outlives the flow, so a sign-in restarted because it lapsed still returns to its page. */
const RETURN_SECONDS = 86_400;

export const GET: RequestHandler = async (event) => {
	const { cookies, url: requestUrl, locals } = event;
	const returnTo = safeReturnPath(requestUrl.searchParams.get('returnTo'));
	if (locals.staff) redirect(303, consolePath(returnTo, locals.locale));

	const limited = await consumeRateLimit(getDb(), {
		key: rateLimitKey('sso-login', limiterAddress(clientIp(event))),
		limit: STARTS_PER_ADDRESS,
		windowSeconds: WINDOW_SECONDS
	});
	if (!limited.allowed) redirect(303, signInFailedPath('throttled', locals.locale));

	const { url, state, codeVerifier } = await beginLogin({
		restarted: requestUrl.searchParams.has('restarted')
	});

	const options = { ...OIDC_FLOW_COOKIE_OPTIONS, maxAge: FLOW_SECONDS };

	cookies.set(OIDC_STATE_COOKIE, state, options);
	cookies.set(OIDC_VERIFIER_COOKIE, codeVerifier, options);
	if (returnTo) {
		cookies.set(OIDC_RETURN_COOKIE, returnTo, { ...options, maxAge: RETURN_SECONDS });
	} else cookies.delete(OIDC_RETURN_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);

	// From the provider's discovery document, never the request, so any origin is allowed.
	redirect(303, url, { external: true });
};
