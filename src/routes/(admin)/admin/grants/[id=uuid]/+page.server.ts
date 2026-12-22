import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { grantHasEnded } from '#lib/nda-types.ts';
import { revokeGrantAction } from '#lib/server/admin/revoke-grant.ts';
import { blockedGrants } from '#lib/server/access/blocked.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { getGrantForAdmin } from '#lib/server/access/grants.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { accessGrant } from '#lib/server/db/schema/index.ts';
import { grantAgreements } from '#lib/server/nda/acceptance.ts';
import { grantRequirements } from '#lib/server/nda/requirements.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	const grant = await getGrantForAdmin(db, params.id);
	if (!grant) error(404, 'Not found');

	const [names, requirements, templates, blocked, agreements] = await Promise.all([
		groupNames(db, locals.locale),
		grantRequirements(db, grant.id),
		// For the names and each agreement's renderability, so the list reads as
		// agreements rather than as uuids.
		listTemplates(db, config.locales),
		// §4's shared predicate, asked for one grant. It reads every required
		// requirement row to answer, which is more than this page needs — but a
		// second, narrower implementation of effectiveness is precisely what §4
		// forbids, and the badge here has to say the same thing as the tile on the
		// Overview and the row on the list.
		blockedGrants(db, config.locales),
		// What it asks for now, from the derivation the gate and the holder's own
		// list read.
		grantAgreements(db, eq(accessGrant.id, grant.id), { locales: config.locales })
	]);

	const byId = new Map(templates.map((template) => [template.id, template]));
	const now = agreements.get(grant.id) ?? { deliverable: 0, unresolvable: 0, owed: [] };

	const displayState = (await grantDisplayStates(db, [grant], config.locales, blocked)).get(
		grant.id
	)!;

	return {
		grant,
		displayState,
		// The same string the <h1> shows (spec §7.3).
		breadcrumb: grant.email,
		blocked: blocked.get(grant.id) ?? [],
		groupNames: names,
		// Null once the grant has ended: it asks nobody for anything then.
		current: !grantHasEnded(displayState)
			? {
					...now,
					owed: now.owed.map((agreement) => {
						const template = byId.get(agreement.templateId);
						return {
							...agreement,
							slug: template?.slug ?? agreement.templateId,
							names: template?.names ?? {}
						};
					})
				}
			: null,
		requirements: requirements.map((row) => {
			const template = byId.get(row.templateId);
			return {
				templateId: row.templateId,
				disposition: row.disposition,
				reason: row.reason,
				slug: template?.slug ?? row.templateId,
				names: template?.names ?? {},
				effectiveVersionNumber: template?.effectiveVersionNumber ?? null
			};
		})
	};
};

export const actions: Actions = {
	revoke: (event) => revokeGrantAction(event, event.params.id)
};
