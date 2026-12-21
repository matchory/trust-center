import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createPostureOp } from '#lib/server/ops/content/posture.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_posture_title() });

export const actions: Actions = {
	// `posture.create` from the label, which the address is made from, and the
	// statement, both in the default locale. The new statement starts
	// unpublished, last in "Nicht gezeigt".
	default: formAction(createPostureOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['label', 'statement'])
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/posture/${(result as { id: string }).id}`, event.locals.locale)
			),
		onFailure: translationFailure,
		fallbackField: 'label'
	})
};
