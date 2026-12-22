import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accessRule, auditEvent } from '../db/schema';
import type { Db } from '../db';

const RULE_ID_FROM_META = sql<string | null>`${auditEvent.meta} ->> 'ruleId'`;

export interface DecidingRule {
	ruleId: string;
	pattern: string | null;
}

/** Read from the audit log, not re-evaluated: rules change, so today's match may not be what decided. */
export async function rulesThatDecided(
	db: Db,
	requestIds: readonly string[]
): Promise<Map<string, DecidingRule>> {
	if (requestIds.length === 0) return new Map();

	const events = await db
		.select({ subjectId: auditEvent.subjectId, ruleId: RULE_ID_FROM_META })
		.from(auditEvent)
		.where(
			and(
				eq(auditEvent.subjectType, 'access_request'),
				inArray(auditEvent.subjectId, [...requestIds]),
				inArray(auditEvent.action, ['access_request.approved', 'access_request.denied'])
			)
		)
		.orderBy(asc(auditEvent.seq));

	const byRequest = new Map<string, string>();
	for (const event of events) {
		// A staff decision writes the same action without a `ruleId`.
		if (event.ruleId && event.subjectId) byRequest.set(event.subjectId, event.ruleId);
	}

	if (byRequest.size === 0) return new Map();

	const named = await db
		.select({ id: accessRule.id, pattern: accessRule.pattern })
		.from(accessRule)
		.where(inArray(accessRule.id, [...new Set(byRequest.values())]));

	const patterns = new Map(named.map((row) => [row.id, row.pattern]));

	return new Map(
		[...byRequest].map(([requestId, ruleId]) => [
			requestId,
			{ ruleId, pattern: patterns.get(ruleId) ?? null }
		])
	);
}

export interface RequestArrival {
	verifiedAt: Date;
	rule: DecidingRule | null;
}

/** Verification writes the first of these events; a staff decision may add a later one. */
export async function requestArrival(db: Db, requestId: string): Promise<RequestArrival | null> {
	const [row] = await db
		.select({
			at: auditEvent.at,
			ruleId: RULE_ID_FROM_META,
			pattern: accessRule.pattern
		})
		.from(auditEvent)
		.leftJoin(accessRule, sql`${accessRule.id} = (${RULE_ID_FROM_META})::uuid`)
		.where(
			and(
				eq(auditEvent.subjectType, 'access_request'),
				eq(auditEvent.subjectId, requestId),
				inArray(auditEvent.action, [
					'access_request.pending',
					'access_request.approved',
					'access_request.denied'
				])
			)
		)
		.orderBy(asc(auditEvent.seq))
		.limit(1);

	if (!row) return null;

	return {
		verifiedAt: row.at,
		rule: row.ruleId ? { ruleId: row.ruleId, pattern: row.pattern } : null
	};
}
