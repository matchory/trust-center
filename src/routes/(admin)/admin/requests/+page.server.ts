import { decidedByRule } from '#lib/access-types.ts';
import { parseRequestSegment } from '#lib/admin-types.ts';
import { rulesThatDecided } from '#lib/server/access/attribution.ts';
import {
	listRequestsForAdmin,
	requestSegmentCounts,
	statusesForSegment,
	unverifiedCount
} from '#lib/server/access/queue.ts';
import { requestDrill } from '#lib/server/analytics/drill.ts';
import { roleReaches } from '#lib/server/auth/console-routes.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDocumentForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const segment = parseRequestSegment(url.searchParams.get('segment'));
	const narrowed = await requestDrill(db, url.searchParams);

	const [requests, counts, unverified, document] = await Promise.all([
		listRequestsForAdmin(db, { statuses: statusesForSegment(segment), where: narrowed.where }),
		requestSegmentCounts(db, narrowed.where),
		narrowed.active && narrowed.unlisted ? unverifiedCount(db, narrowed.where) : 0,
		narrowed.query.documentId ? getDocumentForAdmin(db, narrowed.query.documentId) : null
	]);

	const ruleDecided = requests.filter(decidedByRule).map((row) => row.id);
	const { defaultLocale } = getConfig();

	return {
		requests,
		counts,
		segment,
		mayExport: roleReaches(locals.staff!.role, '/(admin)/admin/requests/export'),
		rules: Object.fromEntries(await rulesThatDecided(db, ruleDecided)),
		narrowed: narrowed.active
			? {
					query: narrowed.query,
					drill: narrowed.drill,
					period: narrowed.period,
					unverified,
					document:
						document &&
						(document.titles[locals.locale] ?? document.titles[defaultLocale] ?? document.slug)
				}
			: null
	};
};
