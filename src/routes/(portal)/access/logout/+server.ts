import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import {
	REQUESTER_SESSION_COOKIE,
	requesterCookieOptions,
	revokeRequesterSession
} from '#lib/server/identity/requester.ts';
import type { RequestHandler } from './$types';

/** An endpoint, so the layout's guard cannot block signing out of an expired session. */
export const POST: RequestHandler = async (event) => {
	const db = getDb();
	const token = event.cookies.get(REQUESTER_SESSION_COOKIE);
	const requesterId = event.locals.requester?.id;

	if (token) {
		await revokeRequesterSession(db, token);

		if (requesterId) {
			await recordEvent(db, {
				action: 'requester.signed_out',
				actor: { type: 'requester', id: requesterId },
				subjectType: 'requester',
				subjectId: requesterId,
				ip: clientIp(event) ?? undefined,
				ua: event.request.headers.get('user-agent') ?? undefined
			});
		}
	}

	event.cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(event.locals.locale));

	redirect(303, localizePath('/', event.locals.locale));
};
