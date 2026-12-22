import { m } from '#lib/paraglide/messages.js';
import { categoryRows } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { documentCategories } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { document } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	landOn,
	reorderOptions,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	createDocumentCategoryOp,
	reorderDocumentCategoriesOp
} from '#lib/server/ops/content/document-categories.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	categories: await categoryRows(getDb(), documentCategories, document.categoryId),
	creating: url.searchParams.has('new'),
	breadcrumb: m.admin_categories()
});

export const actions: Actions = {
	create: formAction(createDocumentCategoryOp, {
		read: (form) => ({ translations: translationsFromForm(form, getConfig().locales, ['name']) }),
		...landOn('/admin/documents/categories'),
		echo: true,
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	reorder: formAction(reorderDocumentCategoriesOp, reorderOptions())
};
