import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { requestOrigin } from '#lib/server/http/client-ip.ts';
import {
	REQUESTER_SESSION_COOKIE,
	requesterCookieOptions,
	signOutRequester
} from '#lib/server/identity/requester.ts';
import type { RequestHandler } from './$types';

/**
 * An endpoint rather than a form action, mirroring the staff sign-out: the
 * subtree's `+layout.server.ts` guard does not run for endpoints, so signing
 * out still works when the session it is revoking has already expired.
 */
export const POST: RequestHandler = async (event) => {
	const token = event.cookies.get(REQUESTER_SESSION_COOKIE);
	if (token) {
		await signOutRequester(getDb(), {
			token,
			requesterId: event.locals.requester?.id ?? null,
			origin: requestOrigin(event)
		});
	}

	// Every attribute must match how it was set, or the delete silently does
	// nothing — see requesterCookieOptions.
	event.cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(event.locals.locale));

	redirect(303, localizePath('/', event.locals.locale));
};
