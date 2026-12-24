import { SUBJECT_KINDS } from '#lib/admin/audit-subject.ts';
import { ACTOR_TYPES, type AuditFilter } from '#lib/server/audit/index.ts';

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
