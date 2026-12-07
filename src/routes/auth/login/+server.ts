import { redirect } from '@sveltejs/kit';
import {
	beginLogin,
	OIDC_STATE_COOKIE,
	OIDC_VERIFIER_COOKIE,
	oidcFlowCookieOptions
} from '#lib/server/auth/oidc.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies }) => {
	const { url, state, codeVerifier } = await beginLogin();

	// Ten minutes to finish signing in at the identity provider.
	const options = { ...oidcFlowCookieOptions(), maxAge: 600 };

	cookies.set(OIDC_STATE_COOKIE, state, options);
	cookies.set(OIDC_VERIFIER_COOKIE, codeVerifier, options);

	// The identity provider's authorization endpoint, read from its discovery
	// document and never from the request, so any origin it names is allowed.
	redirect(303, url, { external: true });
};
