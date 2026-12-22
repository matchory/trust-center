import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { matchesGrantSegment, parseGrantSegment } from '#lib/admin-types.ts';
import { blockedGrants } from '#lib/server/access/blocked.ts';
import { listGrantsForAdmin, revokeGrant } from '#lib/server/access/grants.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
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

	const rows = grants.map((grant) => {
		const problems = blocked.get(grant.id) ?? [];
		return {
			...grant,
			blocked: problems,
			displayState: problems.length > 0 ? ('blocked' as const) : grant.state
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

		const db = getDb();
		if (!(await revokeGrant(db, parsed.data, event.locals.staff!.id))) return { revoked: true };

		await recordEvent(db, {
			action: 'access_grant.revoked',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'access_grant',
			subjectId: parsed.data,
			ip: clientIp(event) ?? undefined
		});

		return { revoked: true };
	}
};
