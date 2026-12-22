import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import {
	createLabel,
	deleteLabel,
	labelSchema,
	LabelInUse,
	listLabels
} from '#lib/server/access/labels.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { duplicateFail, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const MESSAGE = 'Labels are restricted to administrators.';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdminRole(locals, MESSAGE);

	return { labels: await listLabels(getDb()) };
};

export const actions: Actions = {
	create: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await readForm(event.request);
		const parsed = labelSchema.safeParse({
			key: form.get('key'),
			description: form.get('description') ?? ''
		});

		if (!parsed.success) {
			return fail<AdminActionFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'key')
			});
		}

		const db = getDb();

		let id: string;
		try {
			id = await createLabel(db, parsed.data);
		} catch (cause) {
			return duplicateFail(cause, 'key');
		}

		await recordEvent(db, {
			action: 'label.created',
			actor: { type: 'staff', id: staff.id },
			subjectType: 'label',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { key: parsed.data.key }
		});

		return { created: true };
	},

	delete: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await readForm(event.request);
		const parsed = z.string().uuid().safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		const db = getDb();

		let deleted: boolean;
		try {
			deleted = await db.transaction(async (tx) => {
				if (!(await deleteLabel(tx, parsed.data))) return false;
				await recordEvent(tx, {
					action: 'label.deleted',
					actor: { type: 'staff', id: staff.id },
					subjectType: 'label',
					subjectId: parsed.data,
					ip: clientIp(event) ?? undefined
				});
				return true;
			});
		} catch (cause) {
			if (cause instanceof LabelInUse)
				return fail<AdminActionFailure>(409, { field: 'label', message: 'in_use' });
			throw cause;
		}

		return { deleted };
	}
};
