import { error } from '@sveltejs/kit';
import { getConfig } from '$lib/server/config';
import { normaliseQuery, searchPortal, type SearchKind } from '$lib/server/content/search';
import { getDb } from '$lib/server/db/instance';
import { clientIp } from '$lib/server/http/client-ip';
import { consumeRateLimit, rateLimitKey } from '$lib/server/ratelimit';
import type { PortalSectionKey } from '$lib/content-types';
import type { PageServerLoad } from './$types';

/** The portal section a kind of hit lives in; a hit whose section is absent is dropped. */
const SECTION: Record<SearchKind, PortalSectionKey> = {
	document: 'documents',
	control: 'controls',
	answer: 'faq',
	subprocessor: 'subprocessors',
	update: 'updates'
};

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
		key: rateLimitKey('search:ip', clientIp(event) ?? 'unknown'),
		limit: 60,
		windowSeconds: 60
	});
	// `error()` rather than a flag: a load cannot set a status of its own, and the
	// portal's error page renders this one specifically (+error.svelte).
	if (!limited.allowed) error(429, 'Too many searches');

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
		hits: result.hits.filter((hit) => sections.includes(SECTION[hit.kind])),
		truncated: result.truncated
	};
};
