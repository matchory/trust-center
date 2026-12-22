import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import {
	createLabel,
	createLabelFromName,
	deleteLabel,
	labelSchema,
	LabelInUse,
	labelUsage,
	listLabels
} from '#lib/server/access/labels.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { duplicateFail, typedValues, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const MESSAGE = 'Labels are restricted to administrators.';

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdminRole(locals, MESSAGE);

	const db = getDb();
	const [labels, usage] = await Promise.all([listLabels(db), labelUsage(db)]);
	return {
		labels: labels.map((label) => ({
			...label,
			rules: usage.rules.get(label.id) ?? 0,
			facts: usage.facts.get(label.id) ?? 0
		})),
		creating: url.searchParams.has('new')
	};
};

export const actions: Actions = {
	create: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await readForm(event.request);
		const parsed = labelSchema.safeParse({
			name: form.get('name') ?? '',
			key: form.get('key') ?? '',
			description: form.get('description') ?? ''
		});

		if (!parsed.success) {
			return fail<AdminActionFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'key'),
				values: typedValues(form)
			});
		}

		const db = getDb();

		// A typed key is the operator's contract with a CRM: refused when taken, never changed.
		const typed = String(form.get('key') ?? '').trim() !== '';

		let created: string;
		try {
			created = await db.transaction(async (tx) => {
				const { id, key } = typed
					? { id: await createLabel(tx, parsed.data), key: parsed.data.key }
					: await createLabelFromName(tx, parsed.data);
				await recordEvent(tx, {
					action: 'label.created',
					actor: { type: 'staff', id: staff.id },
					subjectType: 'label',
					subjectId: id,
					ip: clientIp(event) ?? undefined,
					meta: { key, name: parsed.data.name }
				});
				return id;
			});
		} catch (cause) {
			const failure = duplicateFail(cause, 'key');
			failure.data.values = typedValues(form);
			return failure;
		}

		redirect(303, localizePath(`/admin/labels/${created}`, event.locals.locale));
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
