import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listSubprocessorOptions } from '#lib/server/content/subprocessors.ts';
import { getUpdateForAdmin } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteUpdateOp,
	setUpdateTranslations,
	updateUpdateOp
} from '#lib/server/ops/content/updates.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const db = getDb();
	// Neither read feeds the other, so they go together rather than one after
	// the other — the picker is the larger of the two.
	const [item, subprocessors] = await Promise.all([
		getUpdateForAdmin(db, params.id),
		listSubprocessorOptions(db)
	]);
	if (!item) error(404, 'Update not found');
	return { post: item, breadcrumb: item.slug, subprocessors };
};

/**
 * An empty datetime-local means "not published", not an invalid date. A filled
 * one is read as the console always read it and handed on as ISO; one that is
 * no date at all goes through as typed, for the operation to refuse on
 * `publishedAt`.
 */
function publishedAt(value: FormDataEntryValue | null): string | null {
	const raw = String(value ?? '').trim();
	if (!raw) return null;
	const date = new Date(raw);
	return Number.isNaN(date.getTime()) ? raw : date.toISOString();
}

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	saveMeta: formAction(updateUpdateOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug'),
			kind: form.get('kind'),
			publishedAt: publishedAt(form.get('publishedAt')),
			subprocessorIds: form.getAll('subprocessorIds').map(String).filter(Boolean)
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setUpdateTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['title', 'body'])
		}),
		fallbackField: 'title'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the update, records nothing.
	remove: formAction(deleteUpdateOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/updates', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/updates', event.locals.locale)),
		fallbackField: 'slug'
	})
};
