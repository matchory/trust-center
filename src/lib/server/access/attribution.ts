import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accessRule, auditEvent } from '../db/schema';
import type { Db } from '../db';

/**
 * The one key either reader wants out of a decision's meta, projected in SQL.
 *
 * Not the whole `meta` document: a decision also carries the domain, the tiers,
 * the grant id and the requirement list, and `rulesThatDecided` reads every
 * decided request there has ever been. Measured over 2,000 of them: 13.2ms and
 * 845kB sorted, against 8.8ms and 252kB — plus 2,000 JSON parses in Node that
 * nothing reads.
 */
const RULE_ID_FROM_META = sql<string | null>`${auditEvent.meta} ->> 'ruleId'`;

/** The rule a decision names, and what that rule is called today. */
export interface DecidingRule {
	ruleId: string;
	/**
	 * Null when the rule has since been deleted. Its pattern survives in
	 * `access_rule.deleted`'s own meta, but recovering it from there is one audit
	 * query per row on a list page — and "a rule that no longer exists" is the
	 * honest thing to tell an operator either way.
	 */
	pattern: string | null;
}

/**
 * Which rule decided each of these requests, read from the ledger.
 *
 * A2 names the rule beneath an auto-decided row *so nobody has to open the
 * request to learn why no human did* (spec §9.1). The `ruleId` comes from the
 * decision's own audit event and never from re-evaluating rules now: rules are
 * editable and deletable, so today's answer to "which rule matches this domain"
 * is not necessarily the rule that decided. That distinction is this module's
 * whole reason to exist — a row must not assert something false about a
 * decision already taken.
 *
 * The *pattern* is then looked up by id, which is a weaker version of the same
 * hazard, taken deliberately: an edited rule is still that rule, and the
 * alternative — a second audit read per row to recover the pattern as it read on
 * the day — is one query per row on a list page. What cannot happen is a
 * *different* rule being named, because the id is what the ledger holds.
 *
 * `audit_event_subject_idx` is `(subject_type, subject_id)`, so this is an
 * indexed read of one `IN` list rather than a scan of a growing table.
 */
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
		// Ascending, so a later decision overwrites an earlier one below.
		// `decideRequest` refuses a second decision, so there should only ever be
		// one — but the ledger is the one table that keeps what was true before a
		// bug was fixed, and "the last decision wins" is the only reading that
		// stays right if a second row ever appears.
		.orderBy(asc(auditEvent.seq));

	const byRequest = new Map<string, string>();
	for (const event of events) {
		// A staff decision writes the same action name with no `ruleId`. That
		// absence is what separates a rule decision from a human one here, with no
		// second query and no new column (spec §8.5.4).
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

/** How a request reached the queue, read from the event verification wrote. */
export interface RequestArrival {
	/** When the requester proved the address. */
	verifiedAt: Date;
	/**
	 * The rule that sent it to review, or null when none matched — which is A3's
	 * *"no matching access rule, so it came to review"*.
	 */
	rule: DecidingRule | null;
}

/**
 * A3's provenance header, for one request.
 *
 * The verification transaction writes exactly one `access_request.<status>`
 * event with the requester as its actor, carrying the rule that won in
 * `meta.ruleId` (null when none matched). That event is therefore both the
 * verification timestamp — which no column stores — and the arrival provenance,
 * read from the ledger for the same reason `rulesThatDecided` reads it there:
 * rules are editable and deletable, so re-evaluating them now would answer a
 * different question than "how did this request get here".
 *
 * Ordered by `seq` and taken first because a later staff decision writes
 * `access_request.approved` under the same subject; the actor type would
 * separate them too, and the ordering is the cheaper predicate over an index
 * that already leads with the subject.
 */
export async function requestArrival(db: Db, requestId: string): Promise<RequestArrival | null> {
	const [row] = await db
		.select({
			at: auditEvent.at,
			ruleId: RULE_ID_FROM_META,
			// Left-joined rather than looked up afterwards: `access_rule.id` is a
			// primary key, so this is a one-row index probe rather than a second
			// round trip on a page load that already waits for two.  A rule deleted
			// since reads as a null pattern, which is the same "a rule that no
			// longer exists" `rulesThatDecided` reports and needs no branch here.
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
