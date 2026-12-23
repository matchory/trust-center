import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accessRule, auditEvent } from '../db/schema';
import type { Db } from '../db';

// The key is inlined: as a parameter its type is unknown, and `->>` also takes an integer.
export const metaText = (key: 'ruleId' | 'blockedBy' | 'termDays' | 'grantId') =>
	sql<string | null>`${auditEvent.meta} ->> ${sql.raw(`'${key}'`)}`;

const RULE_ID_FROM_META = metaText('ruleId');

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
