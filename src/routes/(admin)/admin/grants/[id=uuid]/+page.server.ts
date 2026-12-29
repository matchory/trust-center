import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { grantHolder } from '#lib/admin/grant-holder.ts';
import { grantHasEnded } from '#lib/nda-types.ts';
import { blockedGrants } from '#lib/server/access/blocked.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { getGrantForAdmin, revokeGrant } from '#lib/server/access/grants.ts';
import { namesApart } from '#lib/admin/names.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { invalidFail, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { resolveGrant } from '#lib/server/access/resolve.ts';
import { grantRequirements } from '#lib/server/nda/requirements.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { undrawnAmong } from '#lib/server/nda/undrawn.ts';
import { waiveGrantAgreement } from '#lib/server/nda/waive.ts';
import type { Actions, PageServerLoad } from './$types';

const WaiverForm = z.object({
	templateId: z.string().uuid(),
	reason: z.string().trim().max(500)
});

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	const grant = await getGrantForAdmin(db, params.id);
	if (!grant) error(404, 'Not found');

	const [names, requirements, templates, blocked, resolved] = await Promise.all([
		groupNames(db, locals.locale),
		grantRequirements(db, grant.id),
		listTemplates(db, config.locales),
		blockedGrants(db, config.locales),
		resolveGrant(db, grant.id, { locales: config.locales })
	]);

	const agreementNames = namesApart(templates, locals.locale, config.defaultLocale);
	const byId = new Map(templates.map((template) => [template.id, template]));
	const { deliverable, unresolvable, owed } = resolved ?? {
		deliverable: 0,
		unresolvable: 0,
		owed: []
	};

	const undrawn = await undrawnAmong(
		db,
		owed.flatMap(({ acceptanceId }) => (acceptanceId ? [acceptanceId] : []))
	);

	const displayState = (await grantDisplayStates(db, [grant], config.locales, blocked)).get(
		grant.id
	)!;

	return {
		grant,
		displayState,
		breadcrumb: grantHolder(grant).title,
		blocked: blocked.get(grant.id) ?? [],
		groupNames: names,
		current: !grantHasEnded(displayState)
			? {
					deliverable,
					unresolvable,
					owed: owed.map((agreement) => {
						const template = byId.get(agreement.templateId);
						return {
							...agreement,
							recordDue: agreement.acceptanceId !== null && undrawn.has(agreement.acceptanceId),
							slug: template?.slug ?? agreement.templateId,
							name: agreementNames[agreement.templateId] ?? agreement.templateId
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
				name: agreementNames[row.templateId] ?? row.templateId,
				effectiveVersionNumber: template?.effectiveVersionNumber ?? null
			};
		})
	};
};

export const actions: Actions = {
	revoke: async (event) => {
		await revokeGrant(getDb(), event.params.id, staffAct(event));
		return { revoked: true };
	},
	waive: async (event) => {
		const form = await readForm(event.request);
		const parsed = WaiverForm.safeParse({
			templateId: form.get('templateId'),
			reason: form.get('reason') ?? ''
		});
		if (!parsed.success) return invalidFail(parsed.error, 'templateId');

		const config = getConfig();
		const outcome = await waiveGrantAgreement(
			getDb(),
			event.params.id,
			{ templateId: parsed.data.templateId, reason: parsed.data.reason || null },
			staffAct(event),
			{
				locales: config.locales,
				baseUrl: config.baseUrl,
				linkTtlMinutes: config.magicLinkTtlMinutes
			}
		);
		if (outcome === 'missing') error(404, 'Not found');
		if (outcome !== 'waived') {
			return fail<AdminActionFailure>(409, { field: 'templateId', message: outcome });
		}
		return { waived: parsed.data.templateId };
	}
};
