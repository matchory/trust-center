import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { CONTROL_STATUSES } from '#lib/content-types.ts';
import { removeAction, saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import {
	deleteControl,
	getControlForAdmin,
	listControlGroups,
	setControlEvidence,
	setControlTranslation,
	updateControl
} from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const db = getDb();
	const item = await getControlForAdmin(db, params.id);
	if (!item) error(404, 'Control not found');

	const [groups, documents] = await Promise.all([listControlGroups(db), listDocumentsForAdmin(db)]);
	return { control: item, breadcrumb: item.slug, groups, documents };
};

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'control',
		schema: z.object({
			slug: slugField,
			groupId: z.string().uuid(),
			status: z.enum(CONTROL_STATUSES),
			position: z.coerce.number().int(),
			published: z.boolean(),
			evidence: z.array(z.string())
		}),
		read: (form) => ({
			slug: form.get('slug'),
			groupId: form.get('groupId'),
			status: form.get('status'),
			position: form.get('position') ?? 0,
			published: form.get('published') === 'on',
			evidence: form.getAll('evidence').map(String)
		}),
		update: async (db, id, data) => {
			const { evidence, ...meta } = data;
			if (!(await updateControl(db, id, meta))) return false;
			// Evidence is submitted as the complete set every time, so an empty
			// selection clears it — setControlEvidence deletes the rows.
			await setControlEvidence(db, id, evidence);
			return true;
		},
		isPublished: (data) => data.published,
		// The id list, not a count of it (backlog META-ID-LISTS, decided
		// 2026-09-08). This used to publish `evidenceCount` on the reasoning that
		// "the audit log must not accumulate id lists it cannot query on", while
		// `document.updated`, `api_token.created` and the access-decision events
		// all published theirs — so the log was inconsistent about the same kind
		// of fact. The convention was ruled correct, and a count is the lossy
		// side of it: "three documents became evidence for this control" cannot
		// answer *which*, which is the question an audit of a compliance claim
		// actually asks.
		//
		// Renamed from the form's `evidence` to `evidenceIds` rather than
		// published as-is: these are `document.id` references, and the published
		// shape names id sets `...Ids` everywhere else.
		meta: ({ evidence, ...rest }) => ({ ...rest, evidenceIds: evidence }),
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		touch: (db, id) => updateControl(db, id, {}),
		type: 'control',
		required: ['title'],
		optional: ['description'],
		set: (db, id, locale, values) =>
			setControlTranslation(db, id, locale, {
				title: values.title!,
				description: values.description ?? null
			})
	}),

	remove: removeAction({
		type: 'control',
		remove: deleteControl,
		redirectTo: '/admin/controls'
	})
};
