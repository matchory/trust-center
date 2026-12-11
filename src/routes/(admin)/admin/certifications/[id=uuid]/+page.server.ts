import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getCertificationForAdmin } from '#lib/server/content/certifications.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteCertificationOp,
	setCertificationTranslations,
	updateCertificationOp
} from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const db = getDb();
	const item = await getCertificationForAdmin(db, params.id);
	if (!item) error(404, 'Certification not found');

	return {
		certification: item,
		breadcrumb: item.framework,
		documents: await listDocumentsForAdmin(db)
	};
};

/** An empty input is "none": no issuer, no date, no certificate document. */
const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	saveMeta: formAction(updateCertificationOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug'),
			framework: form.get('framework'),
			issuer: orNull(form.get('issuer')),
			position: Number(form.get('position') ?? 0),
			published: form.get('published') === 'on',
			certificateDocumentId: orNull(form.get('certificateDocumentId')),
			validFrom: orNull(form.get('validFrom')),
			validUntil: orNull(form.get('validUntil'))
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setCertificationTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['scope'])
		}),
		fallbackField: 'scope'
	}),

	// Either way the operator lands on the list: a second click, or a tab left
	// open after somebody else deleted the certification, records nothing.
	remove: formAction(deleteCertificationOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/certifications', event.locals.locale)),
		onNotFound: (event) =>
			redirect(303, localizePath('/admin/certifications', event.locals.locale)),
		fallbackField: 'slug'
	})
};
