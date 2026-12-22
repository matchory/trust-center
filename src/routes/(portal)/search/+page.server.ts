import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { normaliseQuery, searchPortal } from '#lib/server/content/search.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	// Set before anything can throw, so the 429 carries it too.
	event.setHeaders({ 'cache-control': 'private, no-store' });

	const query = normaliseQuery(event.url.searchParams.get('q') ?? '');
	if (query === '') return { query: '', hits: [], truncated: false };

	const limited = await consumeRateLimit(getDb(), {
		key: rateLimitKey('search:ip', limiterAddress(clientIp(event))),
		limit: 60,
		windowSeconds: 60
	});
	if (!limited.allowed) {
		event.setHeaders({ 'retry-after': String(limited.retryAfterSeconds) });
		error(429, 'Too many searches', { code: 'search-throttled' });
	}

	const [{ sections }, result] = await Promise.all([
		event.parent(),
		searchPortal(getDb(), {
			q: query,
			locale: event.locals.locale,
			defaultLocale: getConfig().defaultLocale
		})
	]);

	return {
		query: result.query,
		hits: result.hits.filter((hit) => sections.includes(hit.section)),
		truncated: result.truncated
	};
};
