import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createAnswerOp } from '#lib/server/ops/content/answers.ts';
import { QUESTION_MAX } from '#lib/server/ops/content/shared.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// `?question=…&locale=…` is how an unanswered question (the attention page)
// arrives: the field of that locale is pre-filled. A locale nobody enabled falls
// back to the default, so a stale link still opens a form that can be saved.

export const load: PageServerLoad = async ({ url }) => {
	const { locales, defaultLocale } = getConfig();
	const asked = url.searchParams.get('locale');
	return {
		// The page's own name, for the top bar's last crumb and the tab.
		breadcrumb: m.admin_new_answer_title(),
		categories: await listAnswerCategories(getDb()),
		formLocale: asked !== null && locales.includes(asked) ? asked : defaultLocale,
		// Bounded like the field it fills: a link is typed by anyone.
		question: (url.searchParams.get('question') ?? '').slice(0, QUESTION_MAX)
	};
};

export const actions: Actions = {
	// `answers.create`: publishing is not offered here, so an answer starts
	// unpublished and reaches a reader only when somebody decides in the editor
	// that it should. The slug is made from the default locale's question.
	default: formAction(createAnswerOp, {
		read: (form) => ({
			translations: translationsFromForm(form, getConfig().locales, ['question', 'answer']),
			categoryId: form.get('categoryId'),
			tier: form.get('tier') ?? undefined
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/faq/${(result as { id: string }).id}`, event.locals.locale)
			),
		onFailure: translationFailure,
		fallbackField: 'question'
	})
};
