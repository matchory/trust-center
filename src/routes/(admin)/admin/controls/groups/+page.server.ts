import { getConfig } from '#lib/server/config/index.ts';
import { listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	createControlGroupOp,
	deleteControlGroupOp,
	updateControlGroupOp
} from '#lib/server/ops/content/control-groups.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => ({
	groups: await listControlGroups(getDb()),
	breadcrumb: m.admin_control_groups()
});

const names = (form: FormData) =>
	translationsFromForm(form, getConfig().locales, ['name', 'description']);

export const actions: Actions = {
	create: formAction(createControlGroupOp, {
		read: (form) => ({
			position: Number(form.get('position') ?? 0),
			translations: names(form)
		}),
		fallbackField: 'name'
	}),

	update: formAction(updateControlGroupOp, {
		read: (form) => ({
			id: form.get('id'),
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: names(form)
		}),
		fallbackField: 'id'
	}),

	remove: formAction(deleteControlGroupOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
