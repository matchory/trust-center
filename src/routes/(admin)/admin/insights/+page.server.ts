import { parseWindow } from '#lib/analytics-types.ts';
import { companies, demand, downloads, funnel } from '#lib/server/analytics/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	// Approver and admin both: an approver working the queue is who benefits
	// most from the funnel, and they already see requester identities there
	// (spec §3). The layout's `locals.staff` guard is what keeps strangers out.
	const db = getDb();
	const window = parseWindow(url.searchParams.get('window'));

	const [downloadTotals, funnelTotals, demanded, active, documents] = await Promise.all([
		downloads(db, window),
		funnel(db, window),
		demand(db, window),
		companies(db, window),
		listDocumentsForAdmin(db)
	]);

	// The rankings key on the slug, which the company report also prints; the
	// panel names the document the way the documents list does. A slug that no
	// longer resolves is a deleted document (`documentName` in analytics), and
	// reads as `null` so the page can say so in the console's language.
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
		downloads: { ...downloadTotals, top: named(downloadTotals.top) },
		funnel: funnelTotals,
		demand: named(demanded),
		companies: active
	};
};
