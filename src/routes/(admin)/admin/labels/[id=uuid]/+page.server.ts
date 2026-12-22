import { error, fail } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { getLabel, labelUpdateSchema, updateLabel } from '#lib/server/access/labels.ts';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import type { Actions, PageServerLoad } from './$types';

// Admin only, as the list is: a label is what an access rule keys on.
const MESSAGE = 'Labels are restricted to administrators.';

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdminRole(locals, MESSAGE);
	const label = await getLabel(getDb(), params.id);
	if (!label) error(404, 'Not found');
	return {
		label,
		breadcrumb: [{ label: m.nav_labels(), path: '/admin/labels' }, { label: label.name }]
	};
};

export const actions: Actions = {
	// The name and the description. The key is not in the form: a CRM sends it,
	// so changing it would silently break every integration that does.
	save: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);
		const form = await event.request.formData();
		const parsed = labelUpdateSchema.safeParse({
			name: form.get('name') ?? '',
			description: form.get('description') ?? ''
		});
		if (!parsed.success) {
			return fail<AdminActionFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'name')
			});
		}

		// What the page loaded, which a label is checked by in place of a version.
		// A form without it is not this page's, and is refused as a stale one is.
		const stale = () =>
			fail<AdminActionFailure>(409, { field: 'expectedUpdatedAt', message: 'stale' });
		const name = form.get('_loadedName');
		const description = form.get('_loadedDescription');
		if (typeof name !== 'string' || typeof description !== 'string') return stale();

		const saved = await getDb().transaction(async (tx) => {
			const label = await updateLabel(tx, event.params.id, parsed.data, { name, description });
			// Only a save that happened is recorded: the log is append-only.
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
