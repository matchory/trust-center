import { attentionItems } from '$lib/server/admin/attention';
import {
	overviewTiles,
	portalStatus,
	recentRequests,
	REQUEST_SEGMENTS,
	type RequestSegment
} from '$lib/server/admin/overview';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

// Spec §8. This replaces the 303 to /admin/insights phase 2 parked here
// (spec §9.8) — the analytics panels keep their own route, and this is the
// screen the console opens on again.
export const load: PageServerLoad = async ({ url }) => {
	const db = getDb();
	const { locales } = getConfig();

	// An unknown value falls back rather than erroring: the parameter is
	// user-editable and a typo in a shared link must not 500 the console's front
	// door — the same choice `parseWindow` makes for the dashboard.
	const requested = url.searchParams.get('requests');
	const segment: RequestSegment = REQUEST_SEGMENTS.includes(requested as RequestSegment)
		? (requested as RequestSegment)
		: 'pending';

	// Independent reads, so they go together. Each is somebody else's predicate
	// (spec §4, §8.1, §8.2) rather than a query this page invented — a tile
	// that computed its own would eventually disagree with the screen it links
	// to, in public.
	const [tiles, attention, portal, requests] = await Promise.all([
		overviewTiles(db, { locales }),
		attentionItems(db, { locales }),
		portalStatus(db, locales),
		recentRequests(db, { segment, limit: 5 })
	]);

	return { tiles, attention, portal, requests, segment };
};
