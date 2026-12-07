import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createCertification } from '#lib/server/content/certifications.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { Actions } from './$types';

const schema = z.object({
	slug: slugField,
	framework: z.string().trim().min(1),
	issuer: z.string().trim().min(1)
});

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({
			slug: form.get('slug'),
			framework: form.get('framework'),
			issuer: form.get('issuer')
		});

		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		const db = getDb();
		let id: string;
		try {
			id = await createCertification(db, {
				...parsed.data,
				validFrom: null,
				validUntil: null,
				certificateDocumentId: null
			});
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'certification.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'certification',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug, framework: parsed.data.framework }
		});

		redirect(303, localizePath(`/admin/certifications/${id}`, locals.locale));
	}
};
