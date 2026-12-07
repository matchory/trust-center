import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createSubprocessor } from '#lib/server/content/subprocessors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions } from './$types';

const schema = z.object({
	slug: slugField,
	name: z.string().trim().min(1),
	legalEntity: z.string().trim().min(1),
	// ISO 3166-1 alpha-2, which Intl.DisplayNames resolves on the portal.
	country: z
		.string()
		.trim()
		.regex(/^[A-Z]{2}$/),
	region: z.string().trim().min(1)
});

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({
			slug: form.get('slug'),
			name: form.get('name'),
			legalEntity: form.get('legalEntity'),
			country: String(form.get('country') ?? '').toUpperCase(),
			region: form.get('region')
		});

		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		const db = getDb();
		let id: string;
		try {
			id = await createSubprocessor(db, {
				...parsed.data,
				hostingProvider: null,
				dpaUrl: null,
				startedAt: null,
				endedAt: null
			});
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'subprocessor.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'subprocessor',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug, country: parsed.data.country }
		});

		redirect(303, localizePath(`/admin/subprocessors/${id}`, locals.locale));
	}
};
