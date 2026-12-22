import { error, fail } from '@sveltejs/kit';
import { getLabel, labelUpdateSchema, updateLabel } from '#lib/server/access/labels.ts';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const MESSAGE = 'Labels are restricted to administrators.';

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdminRole(locals, MESSAGE);
	const label = await getLabel(getDb(), params.id);
	if (!label) error(404, 'Not found');
	return {
		label,
		breadcrumb: label.name
	};
};

export const actions: Actions = {
	save: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);
		const form = await readForm(event.request);
		const parsed = labelUpdateSchema.safeParse({
			name: form.get('name') ?? '',
			description: form.get('description') ?? ''
		});
		if (!parsed.success) {
			return fail<AdminActionFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'name')
			});
		}

		// A label has no version, so it is checked against what the page loaded.
		const stale = () =>
			fail<AdminActionFailure>(409, { field: 'expectedUpdatedAt', message: 'stale' });
		const name = form.get('_loadedName');
		const description = form.get('_loadedDescription');
		if (typeof name !== 'string' || typeof description !== 'string') return stale();

		const saved = await getDb().transaction(async (tx) => {
			const label = await updateLabel(tx, event.params.id, parsed.data, { name, description });
			if (label === 'unchanged') return 'saved';
			if (typeof label === 'string') return label;
			await recordEvent(tx, {
				action: 'label.updated',
				actor: { type: 'staff', id: staff.id },
				subjectType: 'label',
				subjectId: event.params.id,
				ip: clientIp(event) ?? undefined,
				meta: { key: label.key, name: parsed.data.name }
			});
			return 'saved';
		});
		if (saved === 'missing') error(404, 'Not found');
		if (saved === 'stale') return stale();
		return { saved: true };
	}
};
