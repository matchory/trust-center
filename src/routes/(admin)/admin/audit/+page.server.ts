import { requireAdminRole } from '#lib/server/admin/guard.ts';
import { ACTOR_TYPES, MAX_LIMIT, queryEvents, type AuditFilter } from '#lib/server/audit/index.ts';
import { eventFrequency } from '#lib/server/audit/frequency.ts';
import { resolveAuditNames } from '#lib/server/audit/subject-names.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { filterFrom, text } from './filter';
import type { PageServerLoad } from './$types';

const PAGE_SIZE = 100;

function link(params: URLSearchParams, key: 'before' | 'after', seq: bigint): string {
	const next = new URLSearchParams(params);
	next.delete(key === 'before' ? 'after' : 'before');
	next.set(key, seq.toString());
	return `?${next.toString()}`;
}

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdminRole(locals, 'The audit log is restricted to administrators.');

	const params = url.searchParams;
	const filter: AuditFilter = {
		...filterFrom(params),
		limit: PAGE_SIZE + 1
	};

	const db = getDb();
	// Not awaited: it reads every matching row, and the page of a hundred must not wait for it.
	const frequency = eventFrequency(db, filterFrom(params));
	// Until the load returns nothing else listens, and an unhandled rejection ends the process.
	frequency.catch(() => {});
	const rows = await queryEvents(db, filter);
	const forward = filter.afterSeq !== undefined;
	const page = forward ? rows.slice(-PAGE_SIZE) : rows.slice(0, PAGE_SIZE);
	const more = rows.length > PAGE_SIZE;

	const names = await resolveAuditNames(db, page);

	// The probe row answers only the direction travelled, and a cursor proves nothing about the other:
	// a hand-edited `?before=99999999` is still the newest page.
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
		const newerExists = forward ? more : hasCursor && (await beyond({ afterSeq: newest }));
		if (olderExists) older = link(params, 'before', oldest);
		if (newerExists) newer = link(params, 'after', newest);
	}

	return {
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
		frequency,
		actorTypes: ACTOR_TYPES,
		older,
		newer,
		exportCap: MAX_LIMIT
	};
};
