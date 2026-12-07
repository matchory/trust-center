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
	// `?segment=`, not the Overview's `?requests=`: that page namespaces its
	// parameter because it embeds one list among several (spec §8.4). This page
	// *is* the list.
	const segment = parseRequestSegment(url.searchParams.get('segment'));

	// Every segment's count, not this one's: the pills carry them, and a pill that
	// only counted the view you are already on would be a label.
	const [requests, counts] = await Promise.all([
		listRequestsForAdmin(db, { statuses: statusesForSegment(segment) }),
		requestSegmentCounts(db)
	]);

	// Only the rows a rule decided (spec §8.5.4), through the predicate
	// `RequestStateBadge` reads — the badge and this list have to name the same
	// rows or a row reads "Auto-approved" with nothing beneath it. Asked as one
	// read for the page rather than one per row, and on the Pending segment the
	// list is empty and it costs no query at all.
	const ruleDecided = requests.filter(decidedByRule).map((row) => row.id);

	return {
		requests,
		counts,
		segment,
		// A plain object, not the Map: it is keyed lookup in the page, and this is
		// what `devalue` ships either way.
		rules: Object.fromEntries(await rulesThatDecided(db, ruleDecided))
	};
};
