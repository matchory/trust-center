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
import { duplicateFail, typedValues, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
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
		requireAdminRole(event.locals, MESSAGE);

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

		// A typed key is the operator's contract with a CRM: refused when taken, never changed.
		const typed = String(form.get('key') ?? '').trim() !== '';

		let created: string;
		try {
			created = typed
				? await createLabel(getDb(), parsed.data, staffAct(event))
				: (await createLabelFromName(getDb(), parsed.data, staffAct(event))).id;
		} catch (cause) {
			const failure = duplicateFail(cause, 'key');
			failure.data.values = typedValues(form);
			return failure;
		}

		redirect(303, localizePath(`/admin/labels/${created}`, event.locals.locale));
	},

	delete: async (event) => {
		requireAdminRole(event.locals, MESSAGE);

		const form = await readForm(event.request);
		const parsed = z.string().uuid().safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		let deleted: boolean;
		try {
			deleted = await deleteLabel(getDb(), parsed.data, staffAct(event));
		} catch (cause) {
			if (cause instanceof LabelInUse)
				return fail<AdminActionFailure>(409, { field: 'label', message: 'in_use' });
			throw cause;
		}

		return { deleted };
	}
};
