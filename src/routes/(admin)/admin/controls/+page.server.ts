import { nameOf } from '#lib/admin/names.ts';
import { parseContentSegment } from '#lib/admin-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listControlGroups, listControlsForAdmin } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { reorderControlsOp } from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';

// One section per group, in the groups' order, each with its controls in
// theirs: the order `controls.reorder` writes is the order shown, so what a
// person drags is what the portal lists.
export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const [controls, groups] = await Promise.all([listControlsForAdmin(db), listControlGroups(db)]);
	const { defaultLocale } = getConfig();

	return {
		segment: parseContentSegment(url.searchParams.get('segment')),
		groups: groups.map((group) => ({
			id: group.id,
			name: nameOf(group.names, locals.locale, defaultLocale) ?? group.slug,
			controls: controls
				.filter((item) => item.groupId === group.id)
				.map(({ id, slug, titles, status, published }) => ({ id, slug, titles, status, published }))
		}))
	};
};

export const actions: Actions = {
	// The console posts the order it shows and no `expectedOrder`: a control
	// added to or moved out of the group since the page loaded makes the ids
	// disagree with the group, which the operation refuses as a precondition.
	reorder: formAction(reorderControlsOp, {
		read: (form) => ({ groupId: form.get('groupId'), ids: form.getAll('id').map(String) }),
		fallbackField: 'ids'
	})
};
