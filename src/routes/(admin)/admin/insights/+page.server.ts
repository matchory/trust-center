import { parseWindow } from '#lib/analytics-types.ts';
import { activity, companies, demand, downloads, funnel } from '#lib/server/analytics/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const window = parseWindow(url.searchParams.get('window'));

	const [downloadTotals, funnelTotals, demanded, active, documents, daily] = await Promise.all([
		downloads(db, window),
		funnel(db, window),
		demand(db, window),
		companies(db, window),
		listDocumentsForAdmin(db),
		activity(db, window)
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
		activity: daily,
		downloads: { ...downloadTotals, top: named(downloadTotals.top) },
		funnel: funnelTotals,
		demand: named(demanded),
		companies: active
	};
};
