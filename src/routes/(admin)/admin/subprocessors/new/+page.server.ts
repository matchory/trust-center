import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createSubprocessorOp } from '#lib/server/ops/content/subprocessors.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	default: formAction(createSubprocessorOp, {
		read: (form) => ({
			slug: form.get('slug'),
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
		fallbackField: 'slug'
	})
};
