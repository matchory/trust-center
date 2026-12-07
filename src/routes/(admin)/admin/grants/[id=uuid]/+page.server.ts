import { error } from '@sveltejs/kit';
import { blockedGrants } from '#lib/server/access/blocked.ts';
import { getGrantForAdmin } from '#lib/server/access/grants.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { grantRequirements } from '#lib/server/nda/requirements.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	const grant = await getGrantForAdmin(db, params.id);
	if (!grant) error(404, 'Not found');

	const [names, requirements, templates, blocked] = await Promise.all([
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
		blockedGrants(db, config.locales)
	]);

	const byId = new Map(templates.map((template) => [template.id, template]));

	return {
		grant,
		// The same string the <h1> shows (spec §7.3).
		breadcrumb: grant.email,
		blocked: blocked.get(grant.id) ?? [],
		groupNames: names,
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
