import { parseRequestSegment } from '#lib/admin-types.ts';
import { listRequestsForAdmin, statusesForSegment } from '#lib/server/access/queue.ts';
import { activity, resolveScope } from '#lib/server/analytics/index.ts';
import { overviewSnapshot } from '#lib/server/admin/overview.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	// The hook redirects too; if it ever did not, these reads would name requesters to a contributor.
	if (locals.staff!.role === 'contributor') {
		redirect(303, localizePath('/admin/library', locals.locale));
	}
	const db = getDb();
	const { locales } = getConfig();
	const segment = parseRequestSegment(url.searchParams.get('requests'));

	const [snapshot, requests, daily] = await Promise.all([
		overviewSnapshot(db, { locales, locale: locals.locale, staffId: locals.staff!.id }),
		listRequestsForAdmin(db, { statuses: statusesForSegment(segment), limit: 5 }),
		resolveScope(db, { window: 30, timezone: 'UTC' }).then((scope) => activity(db, scope))
	]);

	const anyRequest =
		requests.length > 0 || (await listRequestsForAdmin(db, { limit: 1 })).length > 0;

	return { ...snapshot, requests, segment, anyRequest, activity: daily };
};
