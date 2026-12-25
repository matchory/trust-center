import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { resolveAccess } from '#lib/server/access/resolve.ts';
import { grantedAnswers, recordAnswersViewed } from '#lib/server/access/your-answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { refuseForeignNavigation } from '#lib/server/delivery/serve.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	// Loads run in parallel, so the layout's guard does not stop this one.
	const { requester, locale } = event.locals;
	if (!requester) redirect(303, localizePath('/request', locale));
	refuseForeignNavigation(event);

	const db = getDb();
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('answers:requester', requester.id),
		limit: 120,
		windowSeconds: 3600
	});
	if (!limited.allowed) {
		event.setHeaders({ 'retry-after': String(limited.retryAfterSeconds) });
		error(429, 'Too many requests');
	}

	const access = await resolveAccess(db, requester.id, { locales: getConfig().locales });
	const { groups, tiers, count } = await grantedAnswers(db, access, { locale });
	if (count === 0) redirect(303, localizePath('/access', locale));

	// A HEAD request runs this load too and shows nobody anything.
	if (event.request.method === 'GET') {
		const recorded = await recordAnswersViewed(db, {
			requesterId: requester.id,
			ip: clientIp(event),
			ua: event.request.headers.get('user-agent'),
			answerCount: count,
			locale,
			tiers
		});
		if (!recorded) redirect(303, localizePath('/request', locale));
	}

	return { groups };
};
