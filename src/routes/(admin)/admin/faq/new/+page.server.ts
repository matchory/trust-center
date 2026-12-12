import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import { createAnswerOp } from '#lib/server/ops/content/answers.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
	categories: await listAnswerCategories(getDb())
});

export const actions: Actions = {
	// `answers.create`: publishing is not offered here, so an answer starts
	// unpublished and reaches a reader only when somebody decides on the edit
	// page that it should.
	default: formAction(createAnswerOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['question', 'answer']),
			categoryId: form.get('categoryId'),
			tier: form.get('tier') ?? undefined
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/faq/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'question'
	})
};
