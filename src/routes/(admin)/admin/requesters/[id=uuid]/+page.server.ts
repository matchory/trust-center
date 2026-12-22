import { error, fail } from '@sveltejs/kit';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { grantDisplayStates } from '#lib/server/access/display-state.ts';
import { groupNames } from '#lib/server/access/groups.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { getRequesterForAdmin } from '#lib/server/identity/requester.ts';
import { purgeRequester } from '#lib/server/purge.ts';
import { getStorage } from '#lib/server/storage/index.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const person = await getRequesterForAdmin(db, params.id);
	if (!person) error(404, 'Not found');

	const [names, events, states] = await Promise.all([
		groupNames(db, locals.locale),
		// Pseudonymized events no longer carry an actor id, so a purged
		// requester's history correctly comes back empty here.
		queryEvents(db, { actorId: params.id, limit: 50 }),
		grantDisplayStates(db, person.grants, getConfig().locales)
	]);

	return {
		requester: {
			...person,
			grants: person.grants.map((grant) => ({ ...grant, state: states.get(grant.id)! }))
		},
		breadcrumb: person.email,
		groupNames: names,
		events: await auditHistory(db, events)
	};
};

export const actions: Actions = {
	purge: async (event) => {
		const db = getDb();
		const person = await getRequesterForAdmin(db, event.params.id);
		if (!person) error(404, 'Not found');

		// Irreversible, so a second purge is refused rather than quietly
		// rewriting an already-blanked row and logging a second erasure.
		if (person.purgedAt) {
			return fail<AdminActionFailure>(409, { field: 'requester', message: 'purged' });
		}

		await purgeRequester(db, {
			requesterId: event.params.id,
			staffUserId: event.locals.staff!.id,
			ip: clientIp(event),
			storage: getStorage()
		});

		return { purged: true };
	}
};
