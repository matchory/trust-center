import { and, asc, eq, inArray } from 'drizzle-orm';
import type { AuditAction } from '../audit/meta-keys';
import { staffNames } from '../audit/subject-names';
import { accessRequestQuestion, accessRule, auditEvent } from '../db/schema';
import type { Db } from '../db';
import { metaText as text } from './attribution';

export type TimelineStep =
	'submitted' | 'verified' | 'held' | 'approved' | 'denied' | 'asked' | 'closed';

export interface TimelineEntry {
	key: string;
	at: Date;
	step: TimelineStep;
	staff: string | null;
	/** Null for a person's step; a null pattern is a rule deleted since. */
	rule: { pattern: string | null } | null;
	blockedBy: 'tier' | 'requirement' | null;
	termDays: number | null;
	grantId: string | null;
	/** Null once the requester is erased. */
	question: string | null;
}

const STAFF_STEP: Record<string, TimelineStep> = {
	'access_request.approved': 'approved',
	'access_request.denied': 'denied',
	'access_request.info_requested': 'asked',
	'access_request.closed': 'closed'
} satisfies Partial<Record<AuditAction, TimelineStep>>;

const RULE_STEP: Record<string, TimelineStep> = {
	'access_request.pending': 'held',
	'access_request.approved': 'approved',
	'access_request.denied': 'denied'
} satisfies Partial<Record<AuditAction, TimelineStep>>;

// Verification writes its event as the requester, a decision as staff.
export async function requestTimeline(db: Db, requestId: string): Promise<TimelineEntry[]> {
	const events = await db
		.select({
			id: auditEvent.id,
			at: auditEvent.at,
			action: auditEvent.action,
			actorType: auditEvent.actorType,
			actorId: auditEvent.actorId,
			ruleId: text('ruleId'),
			blockedBy: text('blockedBy'),
			termDays: text('termDays'),
			grantId: text('grantId')
		})
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectType, 'access_request'), eq(auditEvent.subjectId, requestId)))
		.orderBy(asc(auditEvent.seq))
		.limit(200);

	const staffIds = events.flatMap((row) =>
		row.actorType === 'staff' && row.actorId ? [row.actorId] : []
	);
	const ruleIds = [...new Set(events.flatMap((row) => (row.ruleId ? [row.ruleId] : [])))];

	const [staff, questions, rules] = await Promise.all([
		staffNames(db, staffIds),
		db
			.select({ askedAt: accessRequestQuestion.askedAt, text: accessRequestQuestion.text })
			.from(accessRequestQuestion)
			.where(eq(accessRequestQuestion.requestId, requestId)),
		ruleIds.length === 0
			? []
			: db
					.select({ id: accessRule.id, pattern: accessRule.pattern })
					.from(accessRule)
					.where(inArray(accessRule.id, ruleIds))
	]);
	const patterns = new Map(rules.map((rule) => [rule.id, rule.pattern]));
	// A question and its event carry one transaction's `now()`.
	const asked = new Map(questions.map((row) => [row.askedAt.getTime(), row.text]));

	const rows = events.map((row) => ({
		...row,
		staff: row.actorId ? (staff.get(row.actorId) ?? null) : null,
		pattern: row.ruleId ? (patterns.get(row.ruleId) ?? null) : null
	}));

	return rows.flatMap((row): TimelineEntry[] => {
		const entry = {
			key: row.id,
			at: row.at,
			staff: null,
			rule: null,
			blockedBy: null,
			termDays: null,
			grantId: null,
			question: null
		};

		if (row.action === 'access_request.submitted') return [{ ...entry, step: 'submitted' }];

		if (row.actorType === 'staff') {
			const step = STAFF_STEP[row.action];
			if (!step) return [];
			return [
				{
					...entry,
					step,
					staff: row.staff,
					termDays: step === 'approved' && row.termDays ? Number(row.termDays) : null,
					grantId: step === 'approved' ? row.grantId : null,
					question: step === 'asked' ? (asked.get(row.at.getTime()) ?? null) : null
				}
			];
		}

		const outcome = RULE_STEP[row.action];
		if (!outcome) return [];

		return [
			{ ...entry, key: `${row.id}:verified`, step: 'verified' },
			{
				...entry,
				step: outcome,
				rule: row.ruleId ? { pattern: row.pattern } : null,
				blockedBy:
					row.blockedBy === 'tier' || row.blockedBy === 'requirement' ? row.blockedBy : null,
				grantId: outcome === 'approved' ? row.grantId : null
			}
		];
	});
}
