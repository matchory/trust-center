import { error, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS } from '$lib/content-types';
import { localizePath } from '$lib/i18n/locale';
import { saveMetaAction, saveTranslationsAction } from '$lib/server/admin/actions';
import { recordEvent } from '$lib/server/audit';
import { listSubprocessorOptions } from '$lib/server/content/subprocessors';
import {
	deleteUpdate,
	getUpdateForAdmin,
	setUpdateSubprocessors,
	setUpdateTranslation,
	updateUpdate
} from '$lib/server/content/updates';
import { getDb } from '$lib/server/db/instance';
import { clientIp } from '$lib/server/http/client-ip';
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
			slug: z
				.string()
				.trim()
				.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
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
			await updateUpdate(db, id, meta);
			// A set-valued field beside scalar metadata, exactly as the control
			// editor's evidence set is. `update` receives `db` so a call site
			// needing two statements does both here rather than forking the helper.
			await setUpdateSubprocessors(db, id, subprocessorIds);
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

	remove: async (event) => {
		const db = getDb();
		await deleteUpdate(db, event.params.id);

		await recordEvent(db, {
			action: 'update.deleted',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'update_post',
			subjectId: event.params.id,
			ip: clientIp(event) ?? undefined
		});

		redirect(303, localizePath('/admin/updates', event.locals.locale));
	}
};
