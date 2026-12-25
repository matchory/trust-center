import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { redirectUri } from '#lib/server/auth/oidc.ts';
import { endColleagueAccess, listSignedIn } from '#lib/server/auth/signed-in.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { scimDecides } from '#lib/server/scim/roles.ts';
import { roleGroups } from '#lib/server/scim/route.ts';
import { createScimSecret, listScimSecrets, revokeScimSecret } from '#lib/server/scim/secret.ts';
import { requestOrigin } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const requireAdmin = (locals: App.Locals) =>
	requireAdminRole(locals, 'Sign-in settings are restricted to administrators.');

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	const { baseUrl, scim, oidc } = getConfig();
	const [secrets, people] = await Promise.all([listScimSecrets(getDb()), listSignedIn(getDb())]);
	return {
		people,
		ownId: locals.staff!.id,
		// `clientSecret` is left out on purpose: whatever is here reaches the page's data.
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
		scimDecides: scim.enabled && (await scimDecides(getDb(), roleGroups())),
		// Live secrets are listed while SCIM is off too: they work again the moment it is turned on.
		scimUrl: scim.enabled ? `${baseUrl}/auth/scim` : null,
		secrets: scim.enabled ? secrets : secrets.filter((secret) => !secret.revokedAt)
	};
};

const rowId = z.string().uuid();

export const actions: Actions = {
	createSecret: async ({ locals }) => {
		const staff = requireAdmin(locals);

		// A crafted POST must not mint a secret while SCIM is off.
		if (!getConfig().scim.enabled) error(404);

		const created = await createScimSecret(getDb(), { staffId: staff.id });
		if (created === 'limit') {
			return fail<AdminActionFailure>(400, { field: 'secret', message: 'limit' });
		}

		return { secret: created.secret };
	},

	revokeSecret: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const parsed = rowId.safeParse(form.get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		if (!(await revokeScimSecret(getDb(), { id: parsed.data, staffId: staff.id }))) error(404);

		return { revoked: true };
	},

	endAccess: async (event) => {
		const staff = requireAdmin(event.locals);

		const form = await readForm(event.request);
		const parsed = rowId.safeParse(form.get('id'));
		if (!parsed.success || parsed.data === staff.id) {
			return fail<AdminActionFailure>(400, { field: 'id' });
		}

		await endColleagueAccess(getDb(), {
			staffId: parsed.data,
			byStaffId: staff.id,
			origin: requestOrigin(event)
		});

		return { ended: true };
	}
};
