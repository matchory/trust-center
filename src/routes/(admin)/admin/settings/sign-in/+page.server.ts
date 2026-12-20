import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { createScimSecret, listScimSecrets, revokeScimSecret } from '#lib/server/scim/secret.ts';
import type { Actions, PageServerLoad } from './$types';

const requireAdmin = (locals: App.Locals) =>
	requireAdminRole(locals, 'Sign-in settings are restricted to administrators.');

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	const { baseUrl, scim } = getConfig();
	return {
		scimEnabled: scim.enabled,
		scimUrl: `${baseUrl}/auth/scim`,
		secrets: await listScimSecrets(getDb())
	};
};

const secretId = z.string().uuid();

export const actions: Actions = {
	/**
	 * A plain native POST from the page, never `use:enhance`, for the reason
	 * `addSecret` on an API client's page records: the secret exists in this
	 * response and nowhere else, and dismissing it must be a real navigation.
	 */
	createSecret: async ({ locals }) => {
		const staff = requireAdmin(locals);

		const created = await createScimSecret(getDb(), { staffId: staff.id });
		if (created === 'limit') {
			return fail<AdminActionFailure>(400, { field: 'secret', message: 'limit' });
		}

		// Returned to the page, never persisted and never logged.
		return { secret: created.secret };
	},

	revokeSecret: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await request.formData();
		const parsed = secretId.safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		if (!(await revokeScimSecret(getDb(), { id: parsed.data, staffId: staff.id }))) error(404);

		return { revoked: true };
	}
};
