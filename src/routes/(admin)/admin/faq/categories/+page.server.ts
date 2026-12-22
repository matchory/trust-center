import { m } from '#lib/paraglide/messages.js';
import { categoryRows } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { answerCategories } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { answer } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	landOn,
	reorderOptions,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	createAnswerCategoryOp,
	reorderAnswerCategoriesOp
} from '#lib/server/ops/content/answer-categories.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	categories: await categoryRows(getDb(), answerCategories, answer.categoryId),
	creating: url.searchParams.has('new'),
	breadcrumb: m.admin_categories()
});

export const actions: Actions = {
	create: formAction(createAnswerCategoryOp, {
		read: (form) => ({ translations: translationsFromForm(form, getConfig().locales, ['name']) }),
		...landOn('/admin/faq/categories'),
		echo: true,
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	reorder: formAction(reorderAnswerCategoriesOp, reorderOptions())
};
