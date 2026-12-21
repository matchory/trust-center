import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createSubprocessorOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_subprocessor_title() });

export const actions: Actions = {
	default: formAction(createSubprocessorOp, {
		read: (form) => ({
			name: form.get('name'),
			legalEntity: form.get('legalEntity'),
			// The operation takes the code as written; the console is the lenient
			// transport, so a lower-case "de" typed into the form still saves.
			country: String(form.get('country') ?? '').toUpperCase(),
			region: form.get('region')
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/subprocessors/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'name'
	})
};
