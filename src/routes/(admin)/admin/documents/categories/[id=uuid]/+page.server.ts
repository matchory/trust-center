import { redirect } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { categoryEditor } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { documentCategories } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { document } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteDocumentCategoryOp,
	updateDocumentCategoryOp
} from '#lib/server/ops/content/document-categories.ts';
import type { Actions, PageServerLoad } from './$types';

const LIST = '/admin/documents/categories';

export const load: PageServerLoad = async ({ params, locals }) => {
	const editor = await categoryEditor(
		getDb(),
		documentCategories,
		document.categoryId,
		'document_category',
		params.id
	);
	const name =
		nameOf(editor.category.names, locals.locale, getConfig().defaultLocale) ?? editor.category.slug;
	return {
		...editor,
		name,
		breadcrumb: [{ label: m.admin_categories(), path: LIST }, { label: name }]
	};
};

// Every write is an operation (operations spec §Transports).
export const actions: Actions = {
	save: formAction(updateDocumentCategoryOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['name'])
		}),
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the category, records nothing.
	remove: formAction(deleteDocumentCategoryOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) => redirect(303, localizePath(LIST, event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath(LIST, event.locals.locale)),
		fallbackField: 'id'
	})
};
