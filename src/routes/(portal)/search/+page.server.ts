import { error } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { normaliseQuery, searchPortal } from '#lib/server/content/search.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	// Never cached, by a shared cache or the browser's: the response echoes the
	// visitor's text, and results are not content anyone should be served from a
	// stale copy. Set before anything can throw, so the 429 carries it too.
	event.setHeaders({ 'cache-control': 'private, no-store' });

	const query = normaliseQuery(event.url.searchParams.get('q') ?? '');
	if (query === '') return { query: '', hits: [], truncated: false };

	// Only a query that costs a statement is counted: opening the page is free.
	// A null address falls back to a shared bucket rather than skipping the check.
	const limited = await consumeRateLimit(getDb(), {
		key: rateLimitKey('search:ip', limiterAddress(clientIp(event))),
		limit: 60,
		windowSeconds: 60
	});
	// `error()` rather than a flag: a load cannot set a status of its own. The
	// code is what the portal's error page words this refusal by (+error.svelte).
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
		// A hit whose section is absent is dropped: its link would answer 404.
		hits: result.hits.filter((hit) => sections.includes(hit.section)),
		truncated: result.truncated
	};
};
