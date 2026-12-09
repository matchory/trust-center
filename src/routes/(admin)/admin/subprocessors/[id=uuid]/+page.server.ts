import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { removeAction, saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import {
	deleteSubprocessor,
	getSubprocessorForAdmin,
	setSubprocessorTranslation,
	updateSubprocessor
} from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const item = await getSubprocessorForAdmin(getDb(), params.id);
	if (!item) error(404, 'Subprocessor not found');
	return { subprocessor: item, breadcrumb: item.name };
};

/** An empty date input submits '', which is "no date", not an invalid one. */
const optionalDate = z
	.string()
	.trim()
	.transform((raw) => (raw ? new Date(raw) : null))
	.refine((date) => date === null || !Number.isNaN(date.getTime()), { message: 'invalid date' });

const optionalText = z
	.string()
	.trim()
	.transform((raw) => raw || null);

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'subprocessor',
		schema: z.object({
			slug: slugField,
			name: z.string().trim().min(1),
			legalEntity: z.string().trim().min(1),
			country: z
				.string()
				.trim()
				.regex(/^[A-Z]{2}$/),
			region: z.string().trim().min(1),
			position: z.coerce.number().int(),
			published: z.boolean(),
			hostingProvider: optionalText,
			dpaUrl: optionalText,
			startedAt: optionalDate,
			endedAt: optionalDate
		}),
		read: (form) => ({
			slug: form.get('slug'),
			name: form.get('name'),
			legalEntity: form.get('legalEntity'),
			country: String(form.get('country') ?? '').toUpperCase(),
			region: form.get('region'),
			position: form.get('position') ?? 0,
			published: form.get('published') === 'on',
			hostingProvider: form.get('hostingProvider') ?? '',
			dpaUrl: form.get('dpaUrl') ?? '',
			startedAt: form.get('startedAt') ?? '',
			endedAt: form.get('endedAt') ?? ''
		}),
		update: (db, id, data) => updateSubprocessor(db, id, data),
		isPublished: (data) => data.published,
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		touch: (db, id) => updateSubprocessor(db, id, {}),
		type: 'subprocessor',
		required: ['purpose', 'dataCategories'],
		set: (db, id, locale, values) =>
			setSubprocessorTranslation(db, id, locale, {
				purpose: values.purpose!,
				dataCategories: values.dataCategories!
			})
	}),

	remove: removeAction({
		type: 'subprocessor',
		remove: deleteSubprocessor,
		redirectTo: '/admin/subprocessors'
	})
};
