import { GATED_TIERS } from './content-types';

export const ACCESS_RULE_ACTIONS = ['auto_approve', 'review', 'deny'] as const;
export type AccessRuleAction = (typeof ACCESS_RULE_ACTIONS)[number];

/**
 * The tiers a scope may name: the gated ones, by the list the gated routes
 * serve, since a grant is what opens those. Not `DOCUMENT_TIERS`: `public` is meaningless in
 * a scope, because a public document needs no grant. Here rather than in
 * `server/access/scope.ts` because the rule and decision forms render one
 * checkbox per tier, and a component may not import a server module.
 */
export const SCOPE_TIERS = GATED_TIERS;
export type ScopeTier = (typeof SCOPE_TIERS)[number];

/**
 * `unverified` is the pre-verification state: the row holds a submission whose
 * email nobody has proven they control. `info_requested` is spec §9.4's third
 * triage outcome. There is deliberately no `pending_acceptance` — that is
 * Phase 3's NDA state, and this phase gates only the request tier.
 */
export const ACCESS_REQUEST_STATUSES = [
	'unverified',
	'pending',
	'info_requested',
	'approved',
	'denied'
] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];

/**
 * The statuses that mean a request is waiting on a person.
 *
 * Exported because three surfaces read this: the sidebar's Requests badge,
 * phase 3's "Waiting for a decision" tile (spec §8.1), and the request rows'
 * `Review` action. A second definition would eventually disagree with the
 * first, in public — a badge saying 3 above a tile saying 4.
 *
 * `unverified` is not here, for the reason `listRequestsForAdmin` leaves those
 * rows out: nobody has proven they control that address, so it is waiting on
 * the requester rather than on staff.
 */
export const OPEN_REQUEST_STATUSES = ['pending', 'info_requested'] as const;

/**
 * Whether a rule decided this request rather than a person (spec §8.5.4).
 *
 * `verify.ts`'s rule path sets `decidedAt` and never `decidedByStaffId`; a staff
 * decision sets both. So a decided request with no staff id is exactly one a
 * rule decided — no new column, and it covers a rule-denied row as well as an
 * auto-approved one.
 *
 * Here, and shared, because two surfaces ask it about the same row and must
 * agree: `RequestStateBadge` decides whether the badge reads "Auto-approved",
 * and the queue's load decides which rows to look a rule up for. They were two
 * spellings of this — one over the status, one over `decidedAt` — which agreed
 * only while nothing set `decidedAt` on an undecided row, and a disagreement
 * would render a badge with no rule beneath it.
 */
export function decidedByRule(request: {
	status: AccessRequestStatus;
	decidedByStaffId: string | null;
}): boolean {
	return (
		(request.status === 'approved' || request.status === 'denied') &&
		request.decidedByStaffId === null
	);
}

export const ACCESS_REQUEST_SOURCES = ['portal', 'invite'] as const;
export type AccessRequestSource = (typeof ACCESS_REQUEST_SOURCES)[number];
