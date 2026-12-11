import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { createUpdateOp } from '#lib/server/ops/content/updates.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	default: formAction(createUpdateOp, {
		read: (form) => ({
			slug: form.get('slug'),
			kind: form.get('kind') ?? 'advisory'
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/updates/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'slug'
	})
};
