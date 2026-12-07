import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { DOCUMENT_TIERS } from '#lib/content-types.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createDocument, listCategories } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { Actions, PageServerLoad } from './$types';

const schema = z.object({
	slug: slugField,
	categoryId: z.string().uuid(),
	tier: z.enum(DOCUMENT_TIERS)
});

export const load: PageServerLoad = async () => ({ categories: await listCategories(getDb()) });

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({
			slug: form.get('slug'),
			categoryId: form.get('categoryId'),
			tier: form.get('tier') ?? 'public'
		});

		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		const db = getDb();
		let id: string;
		try {
			id = await createDocument(db, parsed.data);
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'document.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'document',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug, tier: parsed.data.tier }
		});

		redirect(303, localizePath(`/admin/documents/${id}`, locals.locale));
	}
};
