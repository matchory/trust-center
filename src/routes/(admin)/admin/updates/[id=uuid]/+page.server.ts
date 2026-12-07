import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS } from '#lib/content-types.ts';
import { removeAction, saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import { listSubprocessorOptions } from '#lib/server/content/subprocessors.ts';
import {
	deleteUpdate,
	getUpdateForAdmin,
	setUpdateSubprocessors,
	setUpdateTranslation,
	updateUpdate
} from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { slugField } from '#lib/server/slug.ts';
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

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'update',
		// The audit subject has always been `update_post` while the action reads
		// `update.*`; keeping both preserves continuity with existing rows.
		subjectType: 'update_post',
		schema: z.object({
			slug: slugField,
			kind: z.enum(UPDATE_KINDS),
			// An empty datetime-local means "not published", not an invalid date.
			publishedAt: z
				.string()
				.trim()
				.transform((raw) => (raw ? new Date(raw) : null))
				.refine((date) => date === null || !Number.isNaN(date.getTime()), {
					message: 'invalid date'
				}),
			subprocessorIds: z.array(z.string().uuid())
		}),
		read: (form) => ({
			slug: form.get('slug'),
			kind: form.get('kind'),
			publishedAt: form.get('publishedAt') ?? '',
			subprocessorIds: form.getAll('subprocessorIds').map(String).filter(Boolean)
		}),
		update: async (db, id, data) => {
			const { subprocessorIds, ...meta } = data;
			if (!(await updateUpdate(db, id, meta))) return false;
			// A set-valued field beside scalar metadata, exactly as the control
			// editor's evidence set is. `update` receives `db` so a call site
			// needing two statements does both here rather than forking the helper.
			await setUpdateSubprocessors(db, id, subprocessorIds);
			return true;
		},
		isPublished: (data) => data.publishedAt !== null && data.publishedAt.getTime() <= Date.now(),
		// The id list, not a count of it (backlog META-ID-LISTS, decided
		// 2026-09-08) — same reversal as the control editor, which this one
		// followed into the count in the first place. Which subprocessors an
		// update named is the fact worth keeping: a count cannot answer whether a
		// particular processor was disclosed in a particular post, which is what
		// a customer asking about their own data actually wants.
		//
		// The override stays for `publishedAt`, which is a `Date` the rest of the
		// published shape spells as an ISO string.
		meta: ({ subprocessorIds, ...rest }) => ({
			slug: rest.slug,
			kind: rest.kind,
			publishedAt: rest.publishedAt?.toISOString() ?? null,
			subprocessorIds
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		type: 'update',
		subjectType: 'update_post',
		required: ['title', 'body'],
		set: (db, id, locale, values) =>
			setUpdateTranslation(db, id, locale, { title: values.title!, body: values.body! })
	}),

	remove: removeAction({
		type: 'update',
		subjectType: 'update_post',
		remove: deleteUpdate,
		redirectTo: '/admin/updates'
	})
};
