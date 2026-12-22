import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { matchesGrantSegment, parseGrantSegment } from '#lib/admin-types.ts';
import { blockedGrants } from '#lib/server/access/blocked.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { listGrantsForAdmin, revokeGrant } from '#lib/server/access/grants.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const config = getConfig();
	const segment = parseGrantSegment(url.searchParams.get('segment'));

	// Independent reads, so they go together: the group names are for the scope
	// summary and have nothing to say about which grants exist.
	const [grants, names, blocked] = await Promise.all([
		listGrantsForAdmin(db),
		groupNames(db, locals.locale),
		// §5.2's second control, and the same reading A1's Overview tile shows
		// (spec §4): approval already refuses to *create* a requirement nobody
		// could be shown, but a version can stop being renderable afterwards — a
		// locale added to LOCALES, a version retired — and then nothing else in
		// the system would say so: the requester sits on an unavailable page
		// while `acceptance_due_at` ticks down.
		blockedGrants(db, config.locales)
	]);

	const states = await grantDisplayStates(db, grants, config.locales, blocked);

	const rows = grants.map((grant) => {
		return {
			...grant,
			blocked: blocked.get(grant.id) ?? [],
			// The badge's state, not the column's. `blockedGrants` reports live
			// grants only (spec §4), so a revoked or lapsed grant keeps its own
			// state — "Blocked" over a revocation date would be a screen arguing
			// with itself.
			displayState: states.get(grant.id)!
		};
	});

	// Counted from the unfiltered list, so a pill cannot disagree with the rows
	// it filters to, and server-side because §5.1 requires it: TanStack's
	// faceted counts exist only once JS has run.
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
		const form = await event.request.formData();
		const parsed = grantId.safeParse(form.get('grantId'));
		// Validated rather than passed through: an id that is not a uuid reaches
		// Postgres as a cast error and 500s a page that should have said no.
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'grantId' });

		const db = getDb();
		// The log is append-only, so the event is written only for a revocation
		// that happened: a double submit, or a form from a stale tab, must not
		// add a second one for a grant that was already revoked.
		if (!(await revokeGrant(db, parsed.data, event.locals.staff!.id))) return { revoked: true };

		// Nothing derived from the requester: spec §10 keeps their personal data
		// out of meta, and the grant id already names the row.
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
