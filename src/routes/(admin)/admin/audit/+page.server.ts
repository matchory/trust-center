import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { ACTOR_TYPES, MAX_LIMIT, queryEvents, type AuditFilter } from '#lib/server/audit/index.ts';
import { resolveAuditNames } from '#lib/server/audit/subject-names.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { filterFrom, text } from './filter';
import type { PageServerLoad } from './$types';

const PAGE_SIZE = 100;

export const load: PageServerLoad = async ({ locals, url }) => {
	// Admin only, not approver: the log carries every actor's IP and the full
	// history of the deployment, which is more than triage needs.
	requireAdminRole(locals, 'The audit log is restricted to administrators.');

	const params = url.searchParams;
	const filter: AuditFilter = {
		...filterFrom(params),
		// One more than the page, so the presence of a next page is known
		// without a second count query over a table that only grows.
		limit: PAGE_SIZE + 1
	};

	const db = getDb();
	const rows = await queryEvents(db, filter);
	const page = rows.slice(0, PAGE_SIZE);

	// A5's subject cell is a sentence, and the half of it §10 forbids the event
	// to carry has to be joined for. Resolved from the page already in hand, so
	// `queryEvents` and its keyset on `seq` are untouched — and from `page`
	// rather than `rows`, because the `+1` probe row above is sliced off and
	// must not pull a name nobody renders.
	const names = await resolveAuditNames(db, page);

	let older: string | null = null;
	if (rows.length > PAGE_SIZE) {
		const next = new URLSearchParams(params);
		next.set('before', page.at(-1)!.seq.toString());
		older = `?${next.toString()}`;
	}

	return {
		// `seq` is a bigint and only ever leaves as a cursor, which the server
		// already built above; the rows carry it as a string so the payload
		// stays plain JSON.
		events: page.map((event) => ({ ...event, seq: event.seq.toString() })),
		names,
		filter: {
			action: filter.action ?? '',
			actorType: filter.actorType ?? '',
			from: text(params, 'from'),
			to: text(params, 'to')
		},
		actorTypes: ACTOR_TYPES,
		older,
		// A downloaded file carries no "there is more" affordance the way this
		// page's own `older` button does, so the export's cap has to be stated
		// next to the link rather than discovered by counting rows afterwards.
		exportCap: MAX_LIMIT
	};
};
