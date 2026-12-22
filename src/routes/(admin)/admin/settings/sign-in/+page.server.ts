import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { redirectUri } from '#lib/server/auth/oidc.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { createScimSecret, listScimSecrets, revokeScimSecret } from '#lib/server/scim/secret.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const requireAdmin = (locals: App.Locals) =>
	requireAdminRole(locals, 'Sign-in settings are restricted to administrators.');

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	const { baseUrl, scim, oidc } = getConfig();
	const secrets = await listScimSecrets(getDb());
	return {
		// Everything the page says about the identity provider, field by field:
		// `clientSecret` is deliberately absent, so the secret cannot reach the
		// page's HTML or its serialised data whatever the template does.
		idp: {
			issuer: oidc.issuer,
			clientId: oidc.clientId,
			redirectUri: redirectUri(),
			scopes: oidc.scopes,
			usernameClaim: oidc.usernameClaim,
			groupsClaim: oidc.groupsClaim,
			adminGroup: oidc.adminGroup,
			approverGroup: oidc.approverGroup ?? null,
			contributorGroup: oidc.contributorGroup ?? null
		},
		scimEnabled: scim.enabled,
		// While SCIM is off there is no endpoint to show, and of the secrets only
		// the live ones: they open the endpoint again the moment it is turned on,
		// so a person must be able to see and revoke them before that.
		scimUrl: scim.enabled ? `${baseUrl}/auth/scim` : null,
		secrets: scim.enabled ? secrets : secrets.filter((secret) => !secret.revokedAt)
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

		// The page offers no form while SCIM is off; a crafted POST must not
		// mint a secret for an endpoint that answers 404 anyway.
		if (!getConfig().scim.enabled) error(404);

		const created = await createScimSecret(getDb(), { staffId: staff.id });
		if (created === 'limit') {
			return fail<AdminActionFailure>(400, { field: 'secret', message: 'limit' });
		}

		// Returned to the page, never persisted and never logged.
		return { secret: created.secret };
	},

	revokeSecret: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const parsed = secretId.safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		if (!(await revokeScimSecret(getDb(), { id: parsed.data, staffId: staff.id }))) error(404);

		return { revoked: true };
	}
};
