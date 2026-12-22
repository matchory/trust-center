import { GATED_TIERS } from './content-types';

export const ACCESS_RULE_ACTIONS = ['auto_approve', 'review', 'deny'] as const;
export type AccessRuleAction = (typeof ACCESS_RULE_ACTIONS)[number];

export const SCOPE_TIERS = GATED_TIERS;
export type ScopeTier = (typeof SCOPE_TIERS)[number];

export const ACCESS_REQUEST_STATUSES = [
	'unverified',
	'pending',
	'info_requested',
	'approved',
	'denied'
] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];

/** Not `unverified`: that one waits on the requester, not on staff. */
export const OPEN_REQUEST_STATUSES = ['pending', 'info_requested'] as const;

/** A rule's decision has no staff id (`verify.ts`); a person's always does. */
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
