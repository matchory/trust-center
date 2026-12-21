import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { ACTOR_TYPES, MAX_LIMIT, queryEvents, type AuditFilter } from '#lib/server/audit/index.ts';
import { resolveAuditNames } from '#lib/server/audit/subject-names.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { filterFrom, text } from './filter';
import type { PageServerLoad } from './$types';

const PAGE_SIZE = 100;

/** The current query string with one cursor set and the other dropped. */
function link(params: URLSearchParams, key: 'before' | 'after', seq: bigint): string {
	const next = new URLSearchParams(params);
	next.delete(key === 'before' ? 'after' : 'before');
	next.set(key, seq.toString());
	return `?${next.toString()}`;
}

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
	// Newest first either way, so the `+1` probe row is the oldest when paging
	// back and the newest when paging forward, and is sliced off that end.
	const forward = filter.afterSeq !== undefined;
	const page = forward ? rows.slice(-PAGE_SIZE) : rows.slice(0, PAGE_SIZE);
	const more = rows.length > PAGE_SIZE;

	// A5's subject cell is a sentence, and the half of it §10 forbids the event
	// to carry has to be joined for. Resolved from the page already in hand, so
	// `queryEvents` and its keyset on `seq` are untouched — and from `page`
	// rather than `rows`, because the `+1` probe row above is sliced off and
	// must not pull a name nobody renders.
	const names = await resolveAuditNames(db, page);

	// The direction just travelled is answered by the probe row. The other one
	// is not answered by the cursor having been there: a hand-edited
	// `?before=99999999` is the newest page and still carries a cursor. So it
	// asks for one row past the page's edge, under the same filter.
	const hasCursor = filter.beforeSeq !== undefined || filter.afterSeq !== undefined;
	const beyond = async (edge: Pick<AuditFilter, 'beforeSeq' | 'afterSeq'>) =>
		(
			await queryEvents(db, {
				...filter,
				beforeSeq: undefined,
				afterSeq: undefined,
				...edge,
				limit: 1
			})
		).length > 0;

	let older: string | null = null;
	let newer: string | null = null;
	if (page.length > 0) {
		const oldest = page.at(-1)!.seq;
		const newest = page[0]!.seq;
		const olderExists = forward ? await beyond({ beforeSeq: oldest }) : more;
		// Without a cursor this is the newest page by construction, so no probe.
		const newerExists = forward ? more : hasCursor && (await beyond({ afterSeq: newest }));
		if (olderExists) older = link(params, 'before', oldest);
		if (newerExists) newer = link(params, 'after', newest);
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
			to: text(params, 'to'),
			subjectType: filter.subjectType ?? '',
			subjectId: filter.subjectId ?? ''
		},
		actorTypes: ACTOR_TYPES,
		older,
		newer,
		// A downloaded file carries no "there is more" affordance the way this
		// page's own `older` button does, so the export's cap has to be stated
		// next to the link rather than discovered by counting rows afterwards.
		exportCap: MAX_LIMIT
	};
};
