import { error, redirect } from '@sveltejs/kit';
import { consolePath } from '#lib/server/auth/return-to.ts';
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
	disabled: m.auth_failed_disabled,
	throttled: m.auth_failed_throttled
};

// The other reasons wait on an administrator.
const RETRYABLE: ReadonlySet<SignInFailure> = new Set(['expired', 'exchange', 'idp']);

// From a page load: an endpoint's own error would be the bare static page.
export const load: PageServerLoad = ({ url, locals, setHeaders }) => {
	const reason = url.searchParams.get('reason');
	if (!isSignInFailure(reason)) error(404, 'Not Found');
	if (locals.staff) redirect(303, consolePath(null, locals.locale));
	setHeaders({ 'x-robots-tag': 'noindex, nofollow' });
	error(SIGN_IN_FAILURES[reason], {
		message: MESSAGES[reason](),
		code: 'sign-in-failed',
		retry: RETRYABLE.has(reason)
	});
};
