import { error, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getPostureForAdmin } from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deletePostureOp,
	setPostureTranslations,
	updatePostureOp
} from '#lib/server/ops/content/posture.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getPostureForAdmin(db, params.id);
	if (!item) error(404, 'Statement not found');

	return {
		statement: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'label'), locals.locale, getConfig().defaultLocale) ??
			item.slug,
		documents: await listDocumentsForAdmin(db)
	};
};

const orNull = (value: FormDataEntryValue | null) => String(value ?? '').trim() || null;

export const actions: Actions = {
	saveMeta: formAction(updatePostureOp, {
		read: (form, event) => {
			const kind = form.get('linkKind') ?? 'none';
			return {
				id: event.params.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: form.get('slug'),
				status: form.get('status') ?? 'none',
				linkKind: kind,
				linkDocumentId: kind === 'document' ? orNull(form.get('linkDocumentId')) : null,
				linkSection: kind === 'section' ? orNull(form.get('linkSection')) : null,
				linkUrl: kind === 'url' ? orNull(form.get('linkUrl')) : null,
				position: Number(form.get('position') ?? 0),
				published: form.get('published') === 'on'
			};
		},
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setPostureTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['label', 'statement'])
		}),
		fallbackField: 'label'
	}),

	remove: formAction(deletePostureOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/posture', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/posture', event.locals.locale)),
		fallbackField: 'slug'
	})
};
