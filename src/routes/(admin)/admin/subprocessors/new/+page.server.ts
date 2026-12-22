import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createSubprocessorOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = () => ({ breadcrumb: m.admin_new_subprocessor_title() });

export const actions: Actions = {
	default: formAction(createSubprocessorOp, {
		read: (form) => ({
			name: form.get('name'),
			legalEntity: form.get('legalEntity'),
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
