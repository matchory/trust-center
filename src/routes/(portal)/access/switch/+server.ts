import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	REQUESTER_SESSION_COOKIE,
	requesterCookieOptions,
	validateRequesterSession
} from '#lib/server/identity/requester.ts';
import type { RequestHandler } from './$types';

// The session cookie is scoped to `/{locale}/access`. This runs under the locale being left, where
// the browser still sends it, and re-issues it at the target's path.
export const GET: RequestHandler = async (event) => {
	const target = event.url.searchParams.get('to') ?? '';
	if (!getConfig().locales.includes(target)) {
		error(404, `Locale "${target}" is not enabled on this deployment.`);
	}

	const token = event.cookies.get(REQUESTER_SESSION_COOKIE);
	if (token) {
		// The session's own expiry: switching language must not extend it.
		const session = await validateRequesterSession(getDb(), token);

		if (session) {
			event.cookies.set(REQUESTER_SESSION_COOKIE, token, {
				...requesterCookieOptions(target),
				expires: session.expiresAt
			});
		}

		event.cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(event.locals.locale));
	}

	redirect(303, localizePath('/access', target));
};
