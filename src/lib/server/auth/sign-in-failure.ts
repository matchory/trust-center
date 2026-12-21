import { localizePath } from '#lib/i18n/locale.ts';

/**
 * Why a sign-in ended without a session, and the status its page answers
 * with. The callback is an endpoint, and SvelteKit renders an endpoint's error
 * as the bare static page: no chrome, no way back, no translation. So the
 * callback redirects here instead, and `/{locale}/auth/sso/failed` raises the
 * error from a page load, where the root error page renders it.
 */
export const SIGN_IN_FAILURES = {
	expired: 400,
	idp: 400,
	exchange: 400,
	claims: 400,
	no_role: 403,
	scim_inactive: 403,
	no_username: 403,
	disabled: 403,
	throttled: 429
} as const;

export type SignInFailure = keyof typeof SIGN_IN_FAILURES;

export function isSignInFailure(value: string | null): value is SignInFailure {
	return value !== null && Object.hasOwn(SIGN_IN_FAILURES, value);
}

export function signInFailedPath(reason: SignInFailure, locale: string): string {
	return `${localizePath('/auth/sso/failed', locale)}?reason=${reason}`;
}
