import { decidedByRule } from '#lib/access-types.ts';
import { parseRequestSegment } from '#lib/admin-types.ts';
import { rulesThatDecided } from '#lib/server/access/attribution.ts';
import {
	listRequestsForAdmin,
	requestSegmentCounts,
	statusesForSegment
} from '#lib/server/access/requests.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const db = getDb();
	const segment = parseRequestSegment(url.searchParams.get('segment'));

	const [requests, counts] = await Promise.all([
		listRequestsForAdmin(db, { statuses: statusesForSegment(segment) }),
		requestSegmentCounts(db)
	]);

	const ruleDecided = requests.filter(decidedByRule).map((row) => row.id);

	return {
		requests,
		counts,
		segment,
		rules: Object.fromEntries(await rulesThatDecided(db, ruleDecided))
	};
};
