import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { defaultGrantDays } from '#lib/server/access/grants.ts';
import { consumeSignInLink, verifyRequest } from '#lib/server/access/verify.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import {
	signInRequester,
	REQUESTER_SESSION_COOKIE,
	requesterCookieOptions
} from '#lib/server/identity/requester.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { Actions, PageServerLoad } from './$types';

/** The token is not consumed on GET: a mail scanner following the link would spend it. */
export const load: PageServerLoad = async ({ url }) => {
	// `no-store` comes from the layout: setting a header twice throws.
	return {
		token: url.searchParams.get('token') ?? '',
		// Links mailed by earlier versions carry no purpose.
		confirming: url.searchParams.get('purpose') !== 'sign_in'
	};
};

export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const token = String(form.get('token') ?? '');
		const db = getDb();
		const config = getConfig();
		const ip = clientIp(event);

		const limited = await consumeRateLimit(db, {
			key: rateLimitKey('verify:ip', limiterAddress(ip)),
			limit: 20,
			windowSeconds: 3600
		});
		if (!limited.allowed) return { failed: true };

		const outcome = await verifyRequest(db, {
			token,
			ip,
			ua: event.request.headers.get('user-agent'),
			locale: event.locals.locale,
			grantTtlDays: await defaultGrantDays(db, config.accessGrantDefaultDays),
			staffNotification: config.mail.staffNotificationEmail
				? {
						to: config.mail.staffNotificationEmail,
						locale: config.defaultLocale,
						baseUrl: config.baseUrl
					}
				: null
		});

		// The purpose is in the UPDATE's predicate, so the first attempt cannot spend the other's
		// token.
		const requesterId = outcome.ok
			? outcome.requesterId
			: ((await consumeSignInLink(db, { token, ip, ua: event.request.headers.get('user-agent') }))
					?.requesterId ?? null);

		if (!requesterId) return { failed: true };

		const { token: sessionToken, expiresAt } = await signInRequester(db, {
			requesterId,
			ttlHours: config.requesterSessionTtlHours,
			ip,
			ua: event.request.headers.get('user-agent')
		});

		event.cookies.set(REQUESTER_SESSION_COOKIE, sessionToken, {
			...requesterCookieOptions(event.locals.locale),
			expires: expiresAt
		});

		redirect(
			303,
			`${localizePath('/access', event.locals.locale)}${outcome.ok ? '?confirmed=1' : ''}`
		);
	}
};
