import { redirect } from '@sveltejs/kit';
import { safeReturnPath } from '#lib/server/auth/return-to.ts';
import {
	beginLogin,
	OIDC_RETURN_COOKIE,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	OIDC_FLOW_COOKIE_OPTIONS
} from '#lib/server/auth/oidc.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies, url: requestUrl }) => {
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
