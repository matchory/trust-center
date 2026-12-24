import { SUBJECT_KINDS } from '#lib/admin/audit-subject.ts';
import { DOCUMENT_TIERS } from '#lib/content-types.ts';
import { DEFAULT_TIMEZONE, isDay, isTimeZone } from '#lib/insights.ts';
import { knownTimeZone, spanOf } from '#lib/server/analytics/index.ts';
import { ACTOR_TYPES, type AuditFilter } from '#lib/server/audit/index.ts';
import type { Db } from '#lib/server/db/index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isSubjectKind = (value: string) => (SUBJECT_KINDS as readonly string[]).includes(value);

export function text(params: URLSearchParams, key: string): string {
	return params.get(key)?.trim() ?? '';
}

function day(value: string, endOfDay: boolean): Date | undefined {
	// Postgres has no year 0.
	if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
	const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

export function filterFrom(params: URLSearchParams): AuditFilter {
	const action = text(params, 'action');
	const actorTypeParam = text(params, 'actorType');
	const actorType = ACTOR_TYPES.find((type) => type === actorTypeParam);
	const from = text(params, 'from');
	const to = text(params, 'to');
	const before = text(params, 'before');
	const after = text(params, 'after');
	const subjectType = text(params, 'subjectType');
	const subjectId = text(params, 'subjectId');
	const subject = isSubjectKind(subjectType) && subjectId !== '';

	const document = text(params, 'document').toLowerCase();
	const tier = DOCUMENT_TIERS.find((value) => value === text(params, 'tier'));

	// An instant, where the days of `from` cannot say it: the start of a rolling window.
	const since = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text(params, 'since'))
		? new Date(text(params, 'since'))
		: undefined;

	return {
		since: since && !Number.isNaN(since.getTime()) ? since : undefined,
		documentId: UUID.test(document) ? document : undefined,
		tier,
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

/** With `tz`, the days of `from` and `to` are that timezone's. */
export async function zonedFilterFrom(
	db: Db,
	params: URLSearchParams
): Promise<{ filter: AuditFilter; timezone: string }> {
	const filter = filterFrom(params);
	const named = text(params, 'tz');
	const timezone = isTimeZone(named) ? await knownTimeZone(db, named) : DEFAULT_TIMEZONE;
	if (timezone === DEFAULT_TIMEZONE) return { filter, timezone };

	const from = text(params, 'from');
	const to = text(params, 'to');
	if (isDay(from)) filter.from = (await spanOf(db, { from, to: from }, timezone)).since;
	if (isDay(to)) {
		filter.to = new Date((await spanOf(db, { from: to, to }, timezone)).until.getTime() - 1);
	}
	return { filter, timezone };
}
