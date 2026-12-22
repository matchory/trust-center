import { parseRequestSegment } from '#lib/admin-types.ts';
import { listRequestsForAdmin, statusesForSegment } from '#lib/server/access/requests.ts';
import { overviewSnapshot } from '#lib/server/admin/overview.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// Spec §8. This replaces the 303 to /admin/insights phase 2 parked here
// (spec §9.8) — the analytics panels keep their own route, and this is the
// screen the console opens on again.
export const load: PageServerLoad = async ({ url, locals }) => {
	// The hook sends a contributor on before this runs; here as well so that the
	// overview's reads, which name requesters, never run for one if it did not.
	if (locals.staff!.role === 'contributor') {
		redirect(303, localizePath('/admin/library', locals.locale));
	}
	const db = getDb();
	const { locales } = getConfig();
	const segment = parseRequestSegment(url.searchParams.get('requests'));

	// Two reads, not five: `overviewSnapshot` gathers everything the tiles, the
	// attention panel and the portal panel share, so §4's blocked derivation and
	// the expiring set are each asked for once.
	//
	// The embedded table asks the queue's own read for the newest few of one
	// segment (§8.4), rather than going through a wrapper of its own: the filter
	// and the cap are SQL now, so there was nothing left for one to do, and the
	// two screens reading this list should be seen to read it the same way. *Open*
	// is `pending` plus `info_requested`, and an auto-approved row is decided,
	// which is where A2's own subtitle puts it (§8.5.1).
	const [snapshot, requests] = await Promise.all([
		overviewSnapshot(db, { locales, locale: locals.locale, staffId: locals.staff!.id }),
		listRequestsForAdmin(db, { statuses: statusesForSegment(segment), limit: 5 })
	]);

	// Whether any request exists at all, asked only when this segment is empty:
	// with none anywhere the table gives way to the queue's own empty state,
	// where segment pills over "nothing in this view" would suggest a filter is
	// hiding something.
	const anyRequest =
		requests.length > 0 || (await listRequestsForAdmin(db, { limit: 1 })).length > 0;

	return { ...snapshot, requests, segment, anyRequest };
};
