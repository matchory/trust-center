import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import {
	createLabel,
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
import { label as labelTable } from '#lib/server/db/schema/index.ts';
import { freeSlug } from '#lib/server/slug.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import type { Actions, PageServerLoad } from './$types';

// Admin only, not approver: a label is what an access rule keys on, so creating
// one edits the shape of the policy rather than working a queue.
const MESSAGE = 'Labels are restricted to administrators.';

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdminRole(locals, MESSAGE);

	// The create form opens on "New" (`?new`), a link rather than a script, so
	// it opens without JavaScript too.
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

		const form = await event.request.formData();
		const parsed = labelSchema.safeParse({
			name: form.get('name') ?? '',
			key: form.get('key') ?? '',
			description: form.get('description') ?? ''
		});

		if (!parsed.success) {
			// Typed against the shared failure shape: the `delete` action below
			// also returns a `message`, and svelte-kit's `form` is a union across
			// every action in the file, so an untyped literal here would drop the
			// property from that union rather than leaving it optional.
			return fail<AdminActionFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'key'),
				values: typedValues(form)
			});
		}

		const db = getDb();

		// A key made from the name takes the next free one (`-2`, `-3`), as a
		// slug does; a key typed is the operator's contract with a CRM and is
		// refused when taken, never changed.
		const typed = String(form.get('key') ?? '').trim() !== '';
		const key = typed
			? parsed.data.key
			: await freeSlug(db, labelTable.key, parsed.data.key.slice(0, 47).replace(/-+$/, ''));

		let id: string;
		try {
			id = await createLabel(db, { ...parsed.data, key });
		} catch (cause) {
			const failure = duplicateFail(cause, 'key');
			failure.data.values = typedValues(form);
			return failure;
		}

		await recordEvent(db, {
			action: 'label.created',
			actor: { type: 'staff', id: staff.id },
			subjectType: 'label',
			subjectId: id,
			ip: clientIp(event) ?? undefined,
			meta: { key, name: parsed.data.name }
		});

		// The list without `?new`: the form closes and the new label is in it.
		redirect(303, localizePath('/admin/labels', event.locals.locale));
	},

	delete: async (event) => {
		const staff = requireAdminRole(event.locals, MESSAGE);

		const form = await event.request.formData();
		const parsed = z.string().uuid().safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		const db = getDb();

		let deleted: boolean;
		try {
			deleted = await deleteLabel(db, parsed.data);
		} catch (cause) {
			// The same shape a group in use uses: 409, and the form says why.
			if (cause instanceof LabelInUse)
				return fail<AdminActionFailure>(409, { field: 'label', message: 'in_use' });
			throw cause;
		}

		// Nothing transitioned, so nothing is narrated — the log is append-only
		// and an event describing a deletion that did not happen is permanent.
		if (!deleted) return { deleted: false };

		await recordEvent(db, {
			action: 'label.deleted',
			actor: { type: 'staff', id: staff.id },
			subjectType: 'label',
			subjectId: parsed.data,
			ip: clientIp(event) ?? undefined
		});

		return { deleted: true };
	}
};
