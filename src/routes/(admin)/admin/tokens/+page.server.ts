import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { listTokens, revokeToken } from '$lib/server/api/tokens';
import { getDb } from '$lib/server/db/instance';
import { requireAdmin } from './guard';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	return { tokens: await listTokens(getDb()) };
};

const tokenId = z.string().uuid();

export const actions: Actions = {
	revoke: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await request.formData();
		const parsed = tokenId.safeParse(form.get('id'));
		// Validated rather than passed through: an id that is not a uuid reaches
		// Postgres as a cast error and 500s a page that should have said no.
		if (!parsed.success) return fail(400, { failed: true });

		// `revokeToken` records the audit event itself, and only for a call that
		// actually transitioned a row — so nothing is recorded here.
		await revokeToken(getDb(), { id: parsed.data, staffId: staff.id });

		return { revoked: true };
	}
};
