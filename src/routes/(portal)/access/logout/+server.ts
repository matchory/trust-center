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

/** An endpoint, so the layout's guard cannot block signing out of an expired session. */
export const POST: RequestHandler = async (event) => {
	const token = event.cookies.get(REQUESTER_SESSION_COOKIE);
	if (token) {
		await signOutRequester(getDb(), {
			token,
			requesterId: event.locals.requester?.id ?? null,
			origin: requestOrigin(event)
		});
	}

	event.cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(event.locals.locale));

	redirect(303, localizePath('/', event.locals.locale));
};
