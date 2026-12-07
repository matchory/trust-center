import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createUpdate } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions } from './$types';

const schema = z.object({
	slug: slugField,
	kind: z.enum(UPDATE_KINDS)
});

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({
			slug: form.get('slug'),
			kind: form.get('kind') ?? 'advisory'
		});

		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		const db = getDb();
		// No publication date: a post is a draft until somebody dates it.
		let id: string;
		try {
			id = await createUpdate(db, parsed.data);
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'update.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'update_post',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug, kind: parsed.data.kind }
		});

		redirect(303, localizePath(`/admin/updates/${id}`, locals.locale));
	}
};
