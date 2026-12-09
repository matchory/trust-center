import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { PORTAL_SECTION_KEYS, POSTURE_LINK_KINDS, POSTURE_STATUSES } from '#lib/content-types.ts';
import { removeAction, saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import {
	deletePosture,
	getPostureForAdmin,
	setPostureTranslation,
	updatePosture
} from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const db = getDb();
	const item = await getPostureForAdmin(db, params.id);
	if (!item) error(404, 'Statement not found');

	return {
		statement: item,
		breadcrumb: item.slug,
		documents: await listDocumentsForAdmin(db)
	};
};

/** An empty select or input submits '', which is "not set", not an invalid value. */
const optional = z
	.string()
	.trim()
	.transform((raw) => raw || null);

// The prefix test is the database's own (`link_url LIKE 'https://%'`): `URL`
// alone accepts `HTTPS://…` and `https:example.com`, which the constraint then
// refuses as a 500 instead of a message beside the field.
const isHttpsUrl = (raw: string) => {
	if (!raw.startsWith('https://')) return false;
	try {
		return new URL(raw).protocol === 'https:';
	} catch {
		return false;
	}
};

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'posture',
		subjectType: 'posture_statement',
		schema: z
			.object({
				slug: slugField,
				status: z.enum(POSTURE_STATUSES),
				linkKind: z.enum(POSTURE_LINK_KINDS),
				linkDocumentId: optional.pipe(z.uuid().nullable()),
				linkSection: optional.pipe(z.enum(PORTAL_SECTION_KEYS).nullable()),
				linkUrl: optional,
				position: z.coerce.number().int(),
				published: z.boolean()
			})
			// Exactly the field the kind names is filled in; `read` already blanks
			// the other two, so a stale value left in a hidden control is not an
			// error. Mirrors `posture_statement_link_consistency_check`, so a bad
			// submission is a message beside a field rather than a 500.
			.superRefine((data, ctx) => {
				if (data.linkKind === 'document' && data.linkDocumentId === null) {
					ctx.addIssue({ code: 'custom', path: ['linkDocumentId'], message: 'required' });
				}
				if (data.linkKind === 'section' && data.linkSection === null) {
					ctx.addIssue({ code: 'custom', path: ['linkSection'], message: 'required' });
				}
				if (data.linkKind === 'url' && !(data.linkUrl && isHttpsUrl(data.linkUrl))) {
					ctx.addIssue({ code: 'custom', path: ['linkUrl'], message: 'https url' });
				}
			}),
		read: (form) => {
			const kind = form.get('linkKind') ?? 'none';
			return {
				slug: form.get('slug'),
				status: form.get('status') ?? 'none',
				linkKind: kind,
				linkDocumentId: kind === 'document' ? (form.get('linkDocumentId') ?? '') : '',
				linkSection: kind === 'section' ? (form.get('linkSection') ?? '') : '',
				linkUrl: kind === 'url' ? (form.get('linkUrl') ?? '') : '',
				position: form.get('position') ?? 0,
				published: form.get('published') === 'on'
			};
		},
		update: (db, id, data) => updatePosture(db, id, data),
		isPublished: (data) => data.published,
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		touch: (db, id) => updatePosture(db, id, {}),
		type: 'posture',
		subjectType: 'posture_statement',
		required: ['label', 'statement'],
		set: (db, id, locale, values) =>
			setPostureTranslation(db, id, locale, {
				label: values.label!,
				statement: values.statement!
			})
	}),

	remove: removeAction({
		type: 'posture',
		subjectType: 'posture_statement',
		remove: deletePosture,
		redirectTo: '/admin/posture'
	})
};
