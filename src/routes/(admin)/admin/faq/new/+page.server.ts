import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import { createAnswerOp } from '#lib/server/ops/content/answers.ts';
import type { Actions } from './$types';

export const actions: Actions = {
	// `answers.create`: visibility is not offered here, so an answer starts
	// internal and reaches the public FAQ only when somebody decides on the
	// edit page that it should.
	default: formAction(createAnswerOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['question', 'answer']),
			category: form.get('category')
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/faq/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'question'
	})
};
