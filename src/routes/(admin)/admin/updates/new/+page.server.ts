import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import { createUpdateOp } from '#lib/server/ops/content/updates.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_update_title() });

export const actions: Actions = {
	default: formAction(createUpdateOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['title', 'body']),
			kind: form.get('kind') ?? 'advisory'
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/updates/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'title'
	})
};
