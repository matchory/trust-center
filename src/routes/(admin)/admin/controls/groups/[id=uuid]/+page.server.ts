import { m } from '#lib/paraglide/messages.js';
import { categoryEditor } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { controlGroups } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { control } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	landOn,
	removeTranslationAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteControlGroupOp,
	deleteControlGroupTranslationOp,
	updateControlGroupOp
} from '#lib/server/ops/content/control-groups.ts';
import type { Actions, PageServerLoad } from './$types';

const LIST = '/admin/controls/groups';

export const load: PageServerLoad = async ({ params, locals }) => {
	const editor = await categoryEditor(
		getDb(),
		controlGroups,
		control.groupId,
		'control_group',
		params.id,
		locals.locale
	);
	return {
		...editor,
		breadcrumb: [{ label: m.admin_control_groups(), path: LIST }, { label: editor.name }]
	};
};

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteControlGroupTranslationOp),

	save: formAction(updateControlGroupOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
		}),
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	remove: formAction(deleteControlGroupOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn(LIST),
		fallbackField: 'id'
	})
};
