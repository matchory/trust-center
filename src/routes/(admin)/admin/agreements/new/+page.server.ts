import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createAgreement } from '#lib/server/ops/content/agreements.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	default: formAction(createAgreement, {
		read: (form) => ({ slug: form.get('slug') }),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/agreements/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'slug'
	})
};
