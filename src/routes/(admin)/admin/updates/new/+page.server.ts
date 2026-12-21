import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createUpdateOp } from '#lib/server/ops/content/updates.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_update_title() });

export const actions: Actions = {
	// `updates.create` from the title and body in the default locale, which the
	// address is made from. A new update is a draft: the create has no date.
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
		onFailure: translationFailure,
		fallbackField: 'title'
	})
};
