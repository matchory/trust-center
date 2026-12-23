import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { matchesGrantSegment, parseGrantSegment } from '#lib/admin-types.ts';
import { blockedGrants } from '#lib/server/access/blocked.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { listGrantsForAdmin, revokeGrant } from '#lib/server/access/grants.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const config = getConfig();
	const segment = parseGrantSegment(url.searchParams.get('segment'));

	const [grants, names, blocked] = await Promise.all([
		listGrantsForAdmin(db),
		groupNames(db, locals.locale),
		blockedGrants(db, config.locales)
	]);

	const states = await grantDisplayStates(db, grants, config.locales, blocked);

	const rows = grants.map((grant) => {
		return {
			...grant,
			blocked: blocked.get(grant.id) ?? [],
			displayState: states.get(grant.id)!
		};
	});

	return {
		grants: rows.filter((row) => matchesGrantSegment(row, segment)),
		counts: {
			active: rows.filter((row) => matchesGrantSegment(row, 'active')).length,
			expiring: rows.filter((row) => matchesGrantSegment(row, 'expiring')).length,
			ended: rows.filter((row) => matchesGrantSegment(row, 'ended')).length,
			all: rows.length
		},
		segment,
		groupNames: names
	};
};

const grantId = z.string().uuid();

export const actions: Actions = {
	revoke: async (event) => {
		const form = await readForm(event.request);
		const parsed = grantId.safeParse(form.get('grantId'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'grantId' });

		await revokeGrant(getDb(), parsed.data, staffAct(event));
		return { revoked: true };
	}
};
