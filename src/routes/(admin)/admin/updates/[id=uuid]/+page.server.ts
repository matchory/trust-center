import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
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
import { TRANSLATION_MAX } from '#lib/server/ops/content/shared.ts';
import type { OpError } from '#lib/server/ops/errors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	// Neither read feeds the other, so they go together rather than one after
	// the other — the picker is the larger of the two.
	const [item, subprocessors] = await Promise.all([
		getUpdateForAdmin(db, params.id),
		listSubprocessorOptions(db)
	]);
	if (!item) error(404, 'Update not found');
	return {
		post: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'title'), locals.locale, getConfig().defaultLocale) ??
			item.slug,
		subprocessors
	};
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

/**
 * A text past `TRANSLATION_MAX`, which the input's schema refuses on
 * `translations.<locale>.<field>`, as the page shows it: under the form,
 * naming its locale, since it may sit in a tab the operator never opened. The
 * console set no bound before the operation did, so a post may already hold
 * one; the default mapping would answer `translations`, which the page shows
 * nowhere.
 */
function asTheUpdatePageReadsIt(cause: OpError, _event: unknown, input: unknown) {
	if (cause.code !== 'invalid' || !cause.field) return;
	const [top, locale, field] = cause.field.split('.');
	if (top !== 'translations' || !locale || !field) return;
	const translations = (input as { translations?: Record<string, Record<string, string>> })
		.translations;
	if ((translations?.[locale]?.[field] ?? '').length > TRANSLATION_MAX) {
		return fail<AdminActionFailure>(400, { field, locale, message: 'too-long' });
	}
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
		onFailure: asTheUpdatePageReadsIt,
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
