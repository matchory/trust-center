import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	createAnswerCategoryOp,
	deleteAnswerCategoryOp,
	updateAnswerCategoryOp
} from '#lib/server/ops/content/answer-categories.ts';
import { fail } from '@sveltejs/kit';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async () => ({
	categories: await listAnswerCategories(getDb()),
	breadcrumb: m.admin_categories()
});

const names = (form: FormData) => translationsFromForm(form, getConfig().locales, ['name']);

export const actions: Actions = {
	create: formAction(createAnswerCategoryOp, {
		read: (form) => ({
			position: Number(form.get('position') ?? 0),
			translations: names(form)
		}),
		fallbackField: 'name'
	}),

	update: formAction(updateAnswerCategoryOp, {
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

	remove: formAction(deleteAnswerCategoryOp, {
		read: (form) => ({ id: form.get('id') }),
		onNotFound: () => {},
		fallbackField: 'id'
	})
};
