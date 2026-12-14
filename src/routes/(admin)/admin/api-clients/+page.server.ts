import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { listPrincipals } from '#lib/server/service-principals/store.ts';
import { requireAdmin } from './guard';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	const principals = await listPrincipals(getDb());
	const now = Date.now();

	return {
		// Said on the page because it is a deployment fact the clients cannot
		// change: with the switch off the token endpoint refuses their grant.
		apiEnabled: getConfig().api.enabled,
		principals: principals.map((principal) => ({
			id: principal.id,
			name: principal.name,
			clientId: principal.clientId,
			scopes: principal.scopes,
			disabled: principal.disabledAt !== null,
			// Live as the store counts them: not revoked and not past expiry.
			liveCredentials: principal.credentials.filter(
				(credential) =>
					!credential.revokedAt && (!credential.expiresAt || credential.expiresAt.getTime() > now)
			).length,
			lastUsedAt: principal.credentials.reduce<Date | null>(
				(latest, credential) =>
					credential.lastUsedAt && (!latest || credential.lastUsedAt > latest)
						? credential.lastUsedAt
						: latest,
				null
			)
		}))
	};
};
