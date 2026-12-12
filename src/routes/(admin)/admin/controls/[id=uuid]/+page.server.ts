import { error, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getControlForAdmin, listControlGroups } from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteControlOp,
	setControlTranslations,
	updateControlOp
} from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getControlForAdmin(db, params.id);
	if (!item) error(404, 'Control not found');

	const [groups, documents] = await Promise.all([listControlGroups(db), listDocumentsForAdmin(db)]);
	return {
		control: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'title'), locals.locale, getConfig().defaultLocale) ??
			item.slug,
		groups,
		documents
	};
};

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs. The
// audit meta, including `evidenceIds` rather than the form's `evidence`, is
// the operation's, which kept the console's shape.
export const actions: Actions = {
	saveMeta: formAction(updateControlOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug'),
			groupId: form.get('groupId'),
			status: form.get('status'),
			position: Number(form.get('position') ?? 0),
			published: form.get('published') === 'on',
			// The complete set every time, so an empty selection clears it.
			evidence: form.getAll('evidence').map(String)
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setControlTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['title', 'description'])
		}),
		fallbackField: 'title'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the control, records nothing.
	remove: formAction(deleteControlOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/controls', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/controls', event.locals.locale)),
		fallbackField: 'slug'
	})
};
