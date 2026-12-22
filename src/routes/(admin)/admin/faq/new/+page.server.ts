import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import { createAnswerOp } from '#lib/server/ops/content/answers.ts';
import { QUESTION_MAX } from '#lib/server/ops/content/shared.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async ({ url }) => {
	const { locales, defaultLocale } = getConfig();
	const asked = url.searchParams.get('locale');
	return {
		breadcrumb: m.admin_new_answer_title(),
		categories: await listAnswerCategories(getDb()),
		formLocale: asked !== null && locales.includes(asked) ? asked : defaultLocale,
		question: (url.searchParams.get('question') ?? '').slice(0, QUESTION_MAX)
	};
};

export const actions: Actions = {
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
		fallbackField: 'question'
	})
};
