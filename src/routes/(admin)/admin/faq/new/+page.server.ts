import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createAnswer } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions } from './$types';

const schema = z.object({
	slug: slugField,
	category: z.string().trim().min(1)
});

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({
			slug: form.get('slug'),
			category: form.get('category')
		});

		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		const db = getDb();
		// Visibility is not offered here: an answer starts internal and reaches
		// the public FAQ only when somebody decides on the edit page that it
		// should.
		let id: string;
		try {
			id = await createAnswer(db, parsed.data);
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'answer.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'answer',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug, category: parsed.data.category }
		});

		redirect(303, localizePath(`/admin/faq/${id}`, locals.locale));
	}
};
