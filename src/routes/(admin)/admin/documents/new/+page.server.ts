import { redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { listCategories } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import { createDocumentOp } from '#lib/server/ops/content/documents.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

// The page's own name: the top bar's last crumb and the tab's title. The
// <h1> says the same, and the section crumb before it names the parent.
export const load: PageServerLoad = async () => ({
	categories: await listCategories(getDb()),
	breadcrumb: m.admin_new_document_title()
});

export const actions: Actions = {
	default: formAction(createDocumentOp, {
		read: (form) => ({
			translations: translationsFromForm(form, [getConfig().defaultLocale], ['title']),
			categoryId: form.get('categoryId'),
			tier: form.get('tier') ?? 'public'
		}),
		onSuccess: (result, event) =>
			redirect(
				303,
				localizePath(`/admin/documents/${(result as { id: string }).id}`, event.locals.locale)
			),
		fallbackField: 'title'
	})
};
