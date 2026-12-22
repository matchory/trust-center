import { duplicateFail, invalidFail } from '#lib/server/admin/actions.ts';
import { createGroup, groupSchema, listGroups } from '#lib/server/access/groups.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ groups: await listGroups(getDb()) });

export const actions: Actions = {
	create: async (event) => {
		const form = await readForm(event.request);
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
			return duplicateFail(cause, 'slug');
		}

		await recordEvent(db, {
			action: 'access_group.created',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'access_group',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { ...parsed.data }
		});

		return { saved: true };
	}
};
