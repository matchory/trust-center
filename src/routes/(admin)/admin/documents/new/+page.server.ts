import { listCategories } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	formAction,
	openCreated,
	translationFailure,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import { createDocumentOp } from '#lib/server/ops/content/documents.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => ({
	categories: await listCategories(getDb()),
	breadcrumb: m.admin_new_document_title()
});

export const actions: Actions = {
	default: formAction(createDocumentOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['title', 'summary']),
			categoryId: form.get('categoryId'),
			tier: form.get('tier') ?? 'public'
		}),
		onSuccess: openCreated('/admin/documents'),
		onFailure: translationFailure,
		fallbackField: 'title'
	})
};
