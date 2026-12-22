import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { categoryRows } from '#lib/server/admin/categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { answerCategories } from '#lib/server/content/categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { answer } from '#lib/server/db/schema/index.ts';
import {
	formAction,
	translationFailure,
	translationsFromForm,
	expectedOrderFrom,
	staleOrder
} from '#lib/server/ops/adapters/form.ts';
import {
	createAnswerCategoryOp,
	reorderAnswerCategoriesOp
} from '#lib/server/ops/content/answer-categories.ts';
import type { Actions, PageServerLoad } from './$types';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = async ({ url }) => ({
	categories: await categoryRows(getDb(), answerCategories, answer.categoryId),
	creating: url.searchParams.has('new'),
	breadcrumb: m.admin_categories()
});

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs. A
// category's names are edited on its own page.
export const actions: Actions = {
	// Lands on the list without `?new`, so the form closes and the new
	// category is the last row.
	create: formAction(createAnswerCategoryOp, {
		read: (form) => ({ translations: translationsFromForm(form, getConfig().locales, ['name']) }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/faq/categories', event.locals.locale)),
		echo: true,
		onFailure: translationFailure,
		fallbackField: 'name'
	}),

	// The console posts the order it shows and the order it loaded
	// (`expectedOrder`): a move somebody else made since is refused as stale
	// rather than overwritten, and a row added or deleted since makes the ids
	// disagree with the list, which the operation refuses as a precondition.
	reorder: formAction(reorderAnswerCategoriesOp, {
		read: (form) => ({
			ids: form.getAll('id').map(String),
			expectedOrder: expectedOrderFrom(form)
		}),
		onFailure: staleOrder('ids'),
		fallbackField: 'ids'
	})
};
