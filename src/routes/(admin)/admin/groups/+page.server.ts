import { listGroups } from '#lib/server/access/groups.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { createAccessGroup, reorderAccessGroups } from '#lib/server/ops/access/groups.ts';
import {
	formAction,
	landOn,
	reorderOptions,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	groups: (await listGroups(getDb())).map((group) => ({
		id: group.id,
		slug: group.slug,
		names: group.names,
		held: group.documentCount
	})),
	creating: url.searchParams.has('new')
});

export const actions: Actions = {
	create: formAction(createAccessGroup, {
		read: (form) => ({
			translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
		}),
		...landOn('/admin/groups'),
		echo: true,
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	reorder: formAction(reorderAccessGroups, reorderOptions())
};
