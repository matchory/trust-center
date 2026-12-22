import { getConfig } from '#lib/server/config/index.ts';
import { listCategories } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	createDocumentCategoryOp,
	deleteDocumentCategoryOp,
	updateDocumentCategoryOp
} from '#lib/server/ops/content/document-categories.ts';
import { fail } from '@sveltejs/kit';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => ({
	categories: await listCategories(getDb()),
	breadcrumb: m.admin_categories()
});

const names = (form: FormData) => translationsFromForm(form, getConfig().locales, ['name']);

export const actions: Actions = {
	create: formAction(createDocumentCategoryOp, {
		read: (form) => ({
			position: Number(form.get('position') ?? 0),
			translations: names(form)
		}),
		fallbackField: 'name'
	}),

	update: formAction(updateDocumentCategoryOp, {
		read: (form) => ({
			id: form.get('id'),
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: names(form)
		}),
		onFailure: (cause, _event, input) => {
			const { id } = input as { id: string };
			if (cause.code === 'invalid' && cause.field === 'name') {
				return fail<AdminActionFailure>(400, { field: `name.${id}`, locale: cause.locale });
			}
		},
		fallbackField: 'id'
	}),

	remove: formAction(deleteDocumentCategoryOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
