import { parseWindow } from '#lib/analytics-types.ts';
import {
	activity,
	arrivals,
	companies,
	decisions,
	demand,
	downloads,
	funnel,
	grantFlow,
	headline
} from '#lib/server/analytics/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const window = parseWindow(url.searchParams.get('window'));

	const [top, funnelTotals, demanded, active, documents, daily, totals, decided, hours, grants] =
		await Promise.all([
			downloads(db, window),
			funnel(db, window),
			demand(db, window),
			companies(db, window),
			listDocumentsForAdmin(db),
			activity(db, window),
			headline(db, window),
			decisions(db, window),
			arrivals(db, window),
			grantFlow(db, window)
		]);

	const { defaultLocale } = getConfig();
	const nameBySlug = new Map(
		documents.map((doc) => [
			doc.slug,
			doc.titles[locals.locale] ?? doc.titles[defaultLocale] ?? doc.slug
		])
	);
	const named = <T extends { slug: string }>(rows: T[]) =>
		rows.map((row) => ({ ...row, name: nameBySlug.get(row.slug) ?? null }));

	return {
		window,
		headline: totals,
		activity: daily,
		funnel: funnelTotals,
		decisions: decided,
		arrivals: hours,
		grants,
		downloads: named(top),
		demand: named(demanded),
		companies: active
	};
};
