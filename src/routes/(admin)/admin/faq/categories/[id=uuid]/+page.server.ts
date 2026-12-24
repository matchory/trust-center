import { m } from '#lib/paraglide/messages.js';
import { categoryEditor } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { answerCategories } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { answer } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	landOn,
	removeTranslationAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteAnswerCategoryOp,
	deleteAnswerCategoryTranslationOp,
	updateAnswerCategoryOp
} from '#lib/server/ops/content/answer-categories.ts';
import type { Actions, PageServerLoad } from './$types';

const LIST = '/admin/faq/categories';

export const load: PageServerLoad = async ({ params, locals }) => {
	const editor = await categoryEditor(
		getDb(),
		answerCategories,
		answer.categoryId,
		'answer_category',
		params.id,
		locals.locale
	);
	return {
		...editor,
		breadcrumb: [{ label: m.admin_categories(), path: LIST }, { label: editor.name }]
	};
};

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteAnswerCategoryTranslationOp),

	save: formAction(updateAnswerCategoryOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['name'])
		}),
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	remove: formAction(deleteAnswerCategoryOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn(LIST),
		fallbackField: 'id'
	})
};
