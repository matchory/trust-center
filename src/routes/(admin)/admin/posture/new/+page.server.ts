import { duplicateFail, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createPosture } from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { Actions } from './$types';

const schema = z.object({
	slug: slugField
});

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({ slug: form.get('slug') });

		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'slug' });

		const db = getDb();
		let id: string;
		try {
			id = await createPosture(db, parsed.data);
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'posture.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'posture_statement',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug }
		});

		redirect(303, localizePath(`/admin/posture/${id}`, locals.locale));
	}
};
