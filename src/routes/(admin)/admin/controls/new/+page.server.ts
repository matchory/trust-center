import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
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
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['title']),
			groupId: form.get('groupId'),
			status: form.get('status') ?? undefined
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/controls/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'title'
	})
};
