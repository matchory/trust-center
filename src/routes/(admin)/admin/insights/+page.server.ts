import { parseWindow } from '#lib/analytics-types.ts';
import { companies, demand, downloads, funnel } from '#lib/server/analytics/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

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
