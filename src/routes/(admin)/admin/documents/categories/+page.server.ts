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

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = async () => ({
	categories: await listCategories(getDb()),
	breadcrumb: m.admin_categories()
});

const names = (form: FormData) => translationsFromForm(form, getConfig().locales, ['name']);

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs. The id
// arrives in a form field, one form per row, so the operation validates it.
export const actions: Actions = {
	create: formAction(createDocumentCategoryOp, {
		read: (form) => ({
			position: Number(form.get('position') ?? 0),
			translations: names(form)
		}),
		fallbackField: 'name'
	}),

	// The page has no position input, so none is sent and the position stays.
	update: formAction(updateDocumentCategoryOp, {
		read: (form) => ({
			id: form.get('id'),
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: names(form)
		}),
		// Every row of the list is a form of its own, so a missing name is
		// reported under the row that was submitted.
		onFailure: (cause, _event, input) => {
			const { id } = input as { id: string };
			if (cause.code === 'invalid' && cause.field === 'name') {
				return fail<AdminActionFailure>(400, { field: `name.${id}`, locale: cause.locale });
			}
		},
		fallbackField: 'id'
	}),

	// A second submit of the same form deletes nothing, records nothing, and
	// leaves the page as it is.
	remove: formAction(deleteDocumentCategoryOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
