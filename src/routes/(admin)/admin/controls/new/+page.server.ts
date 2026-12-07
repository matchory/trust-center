import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { CONTROL_STATUSES } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { createControl, listControlGroups } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

const schema = z.object({
	slug: slugField,
	groupId: z.string().uuid(),
	status: z.enum(CONTROL_STATUSES)
});

export const load: PageServerLoad = async () => ({ groups: await listControlGroups(getDb()) });

export const actions: Actions = {
	default: async (event) => {
		const { request, locals } = event;
		const form = await request.formData();
		const parsed = schema.safeParse({
			slug: form.get('slug'),
			groupId: form.get('groupId'),
			status: form.get('status') ?? 'planned'
		});
		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		const db = getDb();
		let id: string;
		try {
			id = await createControl(db, parsed.data);
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'control.created',
			actor: { type: 'staff', id: locals.staff!.id },
			subjectType: 'control',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: parsed.data.slug }
		});

		redirect(303, localizePath(`/admin/controls/${id}`, locals.locale));
	}
};
