import { m } from '#lib/paraglide/messages.js';
import { categoryRows } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { controlGroups } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { control } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	landOn,
	reorderOptions,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	createControlGroupOp,
	reorderControlGroupsOp
} from '#lib/server/ops/content/control-groups.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	groups: await categoryRows(getDb(), controlGroups, control.groupId),
	creating: url.searchParams.has('new'),
	breadcrumb: m.admin_control_groups()
});

export const actions: Actions = {
	create: formAction(createControlGroupOp, {
		read: (form) => ({
			translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
		}),
		...landOn('/admin/controls/groups'),
		echo: true,
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	reorder: formAction(reorderControlGroupsOp, reorderOptions())
};
