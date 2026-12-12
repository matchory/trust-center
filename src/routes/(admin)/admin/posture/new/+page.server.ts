import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import { createPostureOp } from '#lib/server/ops/content/posture.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	default: formAction(createPostureOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['label', 'statement'])
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/posture/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'label'
	})
};
