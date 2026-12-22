import { controlReadableIn } from '#lib/admin/controls.ts';
import { nameOf } from '#lib/admin/names.ts';
import { parseContentSegment } from '#lib/admin-types.ts';
import { isShownControlStatus } from '#lib/content-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listControlGroups, listControlsForAdmin } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, reorderOptions } from '#lib/server/ops/adapters/form.ts';
import { reorderControlsOp } from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const [controls, groups] = await Promise.all([listControlsForAdmin(db), listControlGroups(db)]);
	const { locales, defaultLocale } = getConfig();

	return {
		segment: parseContentSegment(url.searchParams.get('segment')),
		groups: groups.map((group) => ({
			id: group.id,
			name: nameOf(group.names, locals.locale, defaultLocale) ?? group.slug,
			controls: controls
				.filter((item) => item.groupId === group.id)
				.map(({ id, slug, titles, status, published }) => ({
					id,
					slug,
					titles,
					status,
					published,
					shown:
						published &&
						isShownControlStatus(status) &&
						controlReadableIn(Object.keys(titles), Object.keys(group.names), locales, defaultLocale)
							.length > 0
				}))
		}))
	};
};

export const actions: Actions = {
	reorder: formAction(reorderControlsOp, reorderOptions('groupId'))
};
