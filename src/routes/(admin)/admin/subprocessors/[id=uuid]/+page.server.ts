import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getSubprocessorForAdmin } from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteSubprocessorOp,
	setSubprocessorTranslations,
	updateSubprocessorOp
} from '#lib/server/ops/content/subprocessors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const item = await getSubprocessorForAdmin(getDb(), params.id);
	if (!item) error(404, 'Subprocessor not found');
	return { subprocessor: item, breadcrumb: item.name };
};

/** An empty input is "none": no hosting provider, no DPA link, no date. */
const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	saveMeta: formAction(updateSubprocessorOp, {
		read: async (form, event) => ({
			domain: (await getSubprocessorForAdmin(getDb(), event.params.id!))?.domain ?? null,
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug'),
			name: form.get('name'),
			legalEntity: form.get('legalEntity'),
			// The operation takes the code as written; the console is the lenient
			// transport, so a lower-case "de" typed into the form still saves.
			country: String(form.get('country') ?? '').toUpperCase(),
			region: form.get('region'),
			published: form.get('published') === 'on',
			hostingProvider: orNull(form.get('hostingProvider')),
			dpaUrl: orNull(form.get('dpaUrl')),
			startedAt: orNull(form.get('startedAt')),
			endedAt: orNull(form.get('endedAt'))
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setSubprocessorTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['purpose', 'dataCategories'])
		}),
		fallbackField: 'purpose'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the subprocessor, records nothing.
	remove: formAction(deleteSubprocessorOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/subprocessors', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/subprocessors', event.locals.locale)),
		fallbackField: 'slug'
	})
};
