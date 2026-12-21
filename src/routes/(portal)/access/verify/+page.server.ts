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

/**
 * GET only renders a confirmation page. Consuming the token here would let a
 * mail gateway's link scanner burn a single-use link before the person ever
 * sees it (spec §9.2).
 */
export const load: PageServerLoad = async ({ url }) => {
	// `no-store` comes from the subtree's layout, which owns it for everything
	// under /access. Setting it here too makes SvelteKit throw: the same header
	// may not be set twice for one response.
	return {
		token: url.searchParams.get('token') ?? '',
		// Which mail the link came from, so the page names the right action:
		// only the request confirmation carries it, and the page cannot learn the
		// purpose any other way without consuming the token. Not secret, and it
		// decides nothing; the consuming UPDATE still matches on the purpose.
		confirming: url.searchParams.get('purpose') === 'confirm'
	};
};

export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const token = String(form.get('token') ?? '');
		const db = getDb();
		const config = getConfig();
		const ip = clientIp(event);

		// A missing client address falls back to a shared bucket rather than
		// skipping the check — the same choice the request form makes.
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
			// Auto-approval by rule uses the same term a human approval would.
			grantTtlDays: await defaultGrantDays(db, config.accessGrantDefaultDays),
			staffNotification: config.mail.staffNotificationEmail
				? {
						to: config.mail.staffNotificationEmail,
						locale: config.defaultLocale,
						baseUrl: config.baseUrl
					}
				: null
		});

		// One route, two kinds of link: the verification link a submission
		// produces, and the sign-in link a staff decision produces. The purpose is
		// part of the consuming UPDATE's predicate, so the first attempt cannot
		// burn a token belonging to the second.
		const requesterId = outcome.ok
			? outcome.requesterId
			: ((await consumeSignInLink(db, { token, ip, ua: event.request.headers.get('user-agent') }))
					?.requesterId ?? null);

		// A spent, expired, or unknown token all end here, saying the same thing.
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

		// A confirmed request says so once on arrival: with the request still
		// under review the page below is otherwise empty, and nothing would tell
		// the person that the confirmation worked. A sign-in link adds nothing.
		redirect(
			303,
			`${localizePath('/access', event.locals.locale)}${outcome.ok ? '?confirmed=1' : ''}`
		);
	}
};
