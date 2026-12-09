import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { removeAction, saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import {
	deleteCertification,
	getCertificationForAdmin,
	setCertificationTranslation,
	updateCertification
} from '#lib/server/content/certifications.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { slugField } from '#lib/server/slug.ts';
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

/** An empty date input submits '', which is "no date", not an invalid one. */
const optionalDate = z
	.string()
	.trim()
	.transform((raw) => (raw ? new Date(raw) : null))
	.refine((date) => date === null || !Number.isNaN(date.getTime()), { message: 'invalid date' });

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'certification',
		schema: z.object({
			slug: slugField,
			framework: z.string().trim().min(1),
			issuer: z.string().trim().min(1),
			position: z.coerce.number().int(),
			published: z.boolean(),
			// The empty option means "no certificate document", not a missing field.
			certificateDocumentId: z
				.string()
				.trim()
				.transform((raw) => raw || null),
			validFrom: optionalDate,
			validUntil: optionalDate
		}),
		read: (form) => ({
			slug: form.get('slug'),
			framework: form.get('framework'),
			issuer: form.get('issuer'),
			position: form.get('position') ?? 0,
			published: form.get('published') === 'on',
			certificateDocumentId: form.get('certificateDocumentId') ?? '',
			validFrom: form.get('validFrom') ?? '',
			validUntil: form.get('validUntil') ?? ''
		}),
		update: (db, id, data) => updateCertification(db, id, data),
		isPublished: (data) => data.published,
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		touch: (db, id) => updateCertification(db, id, {}),
		type: 'certification',
		required: ['scope'],
		set: (db, id, locale, values) =>
			setCertificationTranslation(db, id, locale, { scope: values.scope! })
	}),

	remove: removeAction({
		type: 'certification',
		remove: deleteCertification,
		redirectTo: '/admin/certifications'
	})
};
