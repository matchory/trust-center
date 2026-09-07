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
	// End of the chosen day, not its start. `<input type="date">` submits
	// `YYYY-MM-DD`, and `new Date('2026-12-31')` is midnight UTC — so a token
	// given an expiry of today would be rejected by `resolveToken` the moment it
	// was minted, and one given tomorrow would die overnight. `expires_at` is
	// compared against `now()`, which is what makes this different from the
	// other date fields in the admin area; /admin/audit's `day(value, true)`
	// takes the same end-of-day reading for the same reason.
	expiresAt: z
		.string()
		.trim()
		.transform((value) => (value ? new Date(`${value}T23:59:59.999Z`) : null))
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
