import { and, asc, eq, sql } from 'drizzle-orm';
import { accessRule, auditEvent, staffUser } from '../db/schema';
import type { Db } from '../db';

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
}

type MetaKey = 'ruleId' | 'blockedBy' | 'termDays' | 'grantId';

// The key is inlined: as a parameter its type is unknown, and `->>` also takes an integer.
const text = (key: MetaKey) => sql<string | null>`${auditEvent.meta} ->> ${sql.raw(`'${key}'`)}`;

const STAFF_STEP: Record<string, TimelineStep> = {
	'access_request.approved': 'approved',
	'access_request.denied': 'denied',
	'access_request.info_requested': 'asked',
	'access_request.closed': 'closed'
};

/** Read from the audit log: verification writes its event as the requester, a decision as staff. */
export async function requestTimeline(db: Db, requestId: string): Promise<TimelineEntry[]> {
	const rows = await db
		.select({
			id: auditEvent.id,
			at: auditEvent.at,
			action: auditEvent.action,
			actorType: auditEvent.actorType,
			staff: staffUser.name,
			ruleId: text('ruleId'),
			pattern: accessRule.pattern,
			blockedBy: text('blockedBy'),
			termDays: text('termDays'),
			grantId: text('grantId')
		})
		.from(auditEvent)
		.leftJoin(
			staffUser,
			and(eq(auditEvent.actorType, 'staff'), sql`${staffUser.id}::text = ${auditEvent.actorId}`)
		)
		.leftJoin(accessRule, sql`${accessRule.id}::text = ${text('ruleId')}`)
		.where(and(eq(auditEvent.subjectType, 'access_request'), eq(auditEvent.subjectId, requestId)))
		.orderBy(asc(auditEvent.seq))
		.limit(200);

	return rows.flatMap((row): TimelineEntry[] => {
		const entry = {
			key: row.id,
			at: row.at,
			staff: null,
			rule: null,
			blockedBy: null,
			termDays: null,
			grantId: null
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
					grantId: step === 'approved' ? row.grantId : null
				}
			];
		}

		const outcome =
			row.action === 'access_request.pending'
				? 'held'
				: row.action === 'access_request.approved'
					? 'approved'
					: row.action === 'access_request.denied'
						? 'denied'
						: null;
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
