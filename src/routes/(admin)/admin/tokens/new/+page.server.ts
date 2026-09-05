import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { API_CAPABILITIES } from '$lib/api-types';
import { listLabels } from '$lib/server/access/labels';
import { createToken } from '$lib/server/api/tokens';
import { getDb } from '$lib/server/db/instance';
import { requireAdmin } from '../guard';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	// Offered even when empty: an operator who has not created a label yet must
	// see that the field exists, or `facts:write` looks like a capability with
	// no configuration behind it.
	return { labels: await listLabels(getDb()) };
};

const mintSchema = z.object({
	name: z.string().trim().min(1).max(100),
	// `.min(1)` and not `.default([])`: a token with no capability can do
	// nothing, and the CHECK on api_token would reject it anyway — better a
	// field error than a 500 from the database.
	capabilities: z.array(z.enum(API_CAPABILITIES)).min(1),
	expiresAt: z
		.string()
		.trim()
		.transform((value) => (value ? new Date(value) : null))
		.refine((value) => value === null || !Number.isNaN(value.getTime()), 'invalid date'),
	labelIds: z.array(z.string().uuid()).default([])
});

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await request.formData();
		const parsed = mintSchema.safeParse({
			name: form.get('name'),
			// One repeated `capabilities` field per checked box, as the tier
			// checkboxes on /admin/rules do it.
			capabilities: form.getAll('capabilities').map(String),
			expiresAt: form.get('expiresAt') ?? '',
			labelIds: form.getAll('labelIds').map(String)
		});

		if (!parsed.success) {
			return fail(400, { field: String(parsed.error.issues[0]?.path[0] ?? 'name') });
		}

		// `createToken` records the audit event itself, with the name and
		// capabilities but never the credential (spec §7.2).
		const { token } = await createToken(getDb(), { ...parsed.data, staffId: staff.id });

		// Returned to the page, never persisted and never logged: this is the one
		// moment the credential exists outside the caller's hands (spec §3.2).
		return { token };
	}
};
