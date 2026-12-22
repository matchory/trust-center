import { listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	openCreated,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createControlOp } from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => ({
	groups: await listControlGroups(getDb()),
	breadcrumb: m.admin_new_control_title()
});

export const actions: Actions = {
	default: formAction(createControlOp, {
		read: (form) => ({
			translations: translationsFromForm(
				form,
				[getConfig().defaultLocale],
				['title', 'description']
			),
			groupId: form.get('groupId'),
			status: form.get('status') ?? undefined
		}),
		onSuccess: openCreated('/admin/controls'),
		onFailure: translationFailure,
		fallbackField: 'title'
	})
};
