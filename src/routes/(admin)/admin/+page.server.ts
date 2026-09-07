import {
	ANALYTICS_WINDOWS,
	companies,
	DEFAULT_WINDOW,
	demand,
	downloads,
	funnel,
	type AnalyticsWindow
} from '$lib/server/analytics';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

/**
 * A hand-edited window is dropped rather than 400'd — the same choice the audit
 * page makes for its date filters. There is deliberately no all-time option:
 * see spec §2.
 */
function parseWindow(value: string | null): AnalyticsWindow {
	const days = Number(value);
	return (ANALYTICS_WINDOWS as readonly number[]).includes(days)
		? (days as AnalyticsWindow)
		: DEFAULT_WINDOW;
}

export const load: PageServerLoad = async ({ url }) => {
	// Approver and admin both: an approver working the queue is who benefits
	// most from the funnel, and they already see requester identities there
	// (spec §3). The layout's `locals.staff` guard is what keeps strangers out.
	const db = getDb();
	const window = parseWindow(url.searchParams.get('window'));

	const [downloadTotals, funnelTotals, demanded, active] = await Promise.all([
		downloads(db, window),
		funnel(db, window),
		demand(db, window),
		companies(db, window)
	]);

	return {
		window,
		downloads: downloadTotals,
		funnel: funnelTotals,
		demand: demanded,
		companies: active
	};
};
