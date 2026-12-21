import { redirect } from '@sveltejs/kit';
import { safeReturnPath } from '#lib/server/auth/return-to.ts';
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

/**
 * Sign-ins one client address may start in ten minutes. Far past what a
 * person needs, even a whole office behind one address; but each start mints
 * the flow cookies a callback needs to reach the IdP's token endpoint, so
 * without a limit anyone could make this server spend its client's allowance
 * at the IdP, and write a failed sign-in to the log, as fast as they can ask.
 */
const STARTS_PER_ADDRESS = 30;
const WINDOW_SECONDS = 600;

export const GET: RequestHandler = async (event) => {
	const { cookies, url: requestUrl, locals } = event;
	const limited = await consumeRateLimit(getDb(), {
		key: rateLimitKey('sso-login', limiterAddress(clientIp(event))),
		limit: STARTS_PER_ADDRESS,
		windowSeconds: WINDOW_SECONDS
	});
	// To the failure page, never to the IdP.
	if (!limited.allowed) redirect(303, signInFailedPath('throttled', locals.locale));

	const { url, state, codeVerifier } = await beginLogin();

	// Ten minutes to finish signing in at the identity provider.
	const options = { ...OIDC_FLOW_COOKIE_OPTIONS, maxAge: 600 };

	cookies.set(OIDC_STATE_COOKIE, state, options);
	cookies.set(OIDC_VERIFIER_COOKIE, codeVerifier, options);
	// Back to the console page that sent the person here (an agent's consent
	// page, typically), if it is one. Anything else is dropped, not followed.
	const returnTo = safeReturnPath(requestUrl.searchParams.get('returnTo'));
	if (returnTo) cookies.set(OIDC_RETURN_COOKIE, returnTo, options);
	else cookies.delete(OIDC_RETURN_COOKIE, OIDC_FLOW_COOKIE_OPTIONS);

	// The identity provider's authorization endpoint, read from its discovery
	// document and never from the request, so any origin it names is allowed.
	redirect(303, url, { external: true });
};
