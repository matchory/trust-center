import { SUBJECT_KINDS } from '#lib/admin/audit-subject.ts';
import { ACTOR_TYPES, type AuditFilter } from '#lib/server/audit/index.ts';

/** A subject type the log can record: anything else is a hand-edited URL, dropped like a bad date. */
const isSubjectKind = (value: string) => (SUBJECT_KINDS as readonly string[]).includes(value);

export function text(params: URLSearchParams, key: string): string {
	return params.get(key)?.trim() ?? '';
}

/**
 * A `<input type="date">` submits `YYYY-MM-DD` or nothing. Anything else is a
 * hand-edited URL: it is dropped rather than 400'd, because a filter that
 * cannot be parsed is not an attack and the page still has something to show.
 * `to` covers the whole day — an auditor asking for "up to the 5th" means the
 * end of the 5th, not its first instant.
 */
function day(value: string, endOfDay: boolean): Date | undefined {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
	const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * The query string, turned into a filter — shared between the page
 * (`+page.server.ts`) and the CSV export (`export/+server.ts`) so the two
 * surfaces cannot disagree about what a filter means: actor-type validation
 * against `ACTOR_TYPES`, the day-boundary rule in `day()`, and the `before`
 * and `after` cursors. Callers set their own `limit` — the page pages, the export caps at
 * `MAX_LIMIT`.
 *
 * Here rather than exported from `+page.server.ts` because a `+page.server.ts`
 * module may only export `load` and a handful of other named exports SvelteKit
 * recognises — `vite build` refuses anything else, which `pnpm dev` never
 * catches. Same shape as `../rules/audit-meta.ts`, which exists for the same
 * reason.
 */
export function filterFrom(params: URLSearchParams): AuditFilter {
	const action = text(params, 'action');
	const actorTypeParam = text(params, 'actorType');
	const actorType = ACTOR_TYPES.find((type) => type === actorTypeParam);
	const from = text(params, 'from');
	const to = text(params, 'to');
	const before = text(params, 'before');
	const after = text(params, 'after');
	// One item's history, as an editor's history panel links to it. Both or
	// neither: a subject id means nothing without the type it belongs to.
	const subjectType = text(params, 'subjectType');
	const subjectId = text(params, 'subjectId');
	const subject = isSubjectKind(subjectType) && subjectId !== '';

	return {
		action: action || undefined,
		actorType,
		from: day(from, false),
		to: day(to, true),
		beforeSeq: /^\d+$/.test(before) ? BigInt(before) : undefined,
		afterSeq: /^\d+$/.test(after) ? BigInt(after) : undefined,
		subjectType: subject ? subjectType : undefined,
		subjectId: subject ? subjectId : undefined
	};
}
