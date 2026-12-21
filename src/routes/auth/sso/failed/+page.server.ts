import { error } from '@sveltejs/kit';
import {
	isSignInFailure,
	SIGN_IN_FAILURES,
	type SignInFailure
} from '#lib/server/auth/sign-in-failure.ts';
import { m } from '#lib/paraglide/messages.js';
import type { PageServerLoad } from './$types';

const MESSAGES: Record<SignInFailure, () => string> = {
	expired: m.auth_failed_expired,
	idp: m.auth_failed_idp,
	exchange: m.auth_failed_exchange,
	claims: m.auth_failed_claims,
	no_role: m.auth_failed_no_role,
	scim_inactive: m.auth_failed_scim_inactive,
	no_username: m.auth_failed_no_username,
	disabled: m.auth_failed_disabled
};

// The reasons another attempt can fix: a stale or cross-tab start, an exchange
// that failed in transit, and a provider that declined (often a cancelled
// prompt). The rest wait on an administrator.
const RETRYABLE: ReadonlySet<SignInFailure> = new Set(['expired', 'exchange', 'idp']);

// Where the callback sends a sign-in that ended without a session. Raised as
// an error so the root error page renders it in the portal's chrome, with the
// status the refusal always had. An unknown reason is a hand-typed address,
// and gets the plain not-found page.
export const load: PageServerLoad = ({ url, setHeaders }) => {
	const reason = url.searchParams.get('reason');
	if (!isSignInFailure(reason)) error(404, 'Not Found');
	setHeaders({ 'x-robots-tag': 'noindex, nofollow' });
	error(SIGN_IN_FAILURES[reason], {
		message: MESSAGES[reason](),
		code: 'sign-in-failed',
		retry: RETRYABLE.has(reason)
	});
};
