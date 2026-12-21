import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { createGroup, groupSchema, listGroups } from '#lib/server/access/groups.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ groups: await listGroups(getDb()) });

export const actions: Actions = {
	create: async (event) => {
		const form = await event.request.formData();
		const parsed = groupSchema.safeParse({
			slug: form.get('slug'),
			position: form.get('position') ?? 0
		});

		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		try {
			await createGroup(getDb(), parsed.data, staffAct(event));
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		return { saved: true };
	}
};
