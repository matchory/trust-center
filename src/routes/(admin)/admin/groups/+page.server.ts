import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { createGroup, groupSchema, listGroups } from '#lib/server/access/groups.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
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

		const db = getDb();
		let id: string;
		try {
			id = await createGroup(db, parsed.data);
		} catch (cause) {
			// A value somebody already used is an operator typo, not a 500.
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'access_group.created',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'access_group',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			// Operator configuration, not requester data, so the whole thing belongs
			// in meta — the same reasoning `access_rule.created` records.
			meta: { ...parsed.data }
		});

		return { saved: true };
	}
};
