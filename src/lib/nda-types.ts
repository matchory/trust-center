export const ACCEPTANCE_SCOPES = ['person', 'domain'] as const;
export type AcceptanceScope = (typeof ACCEPTANCE_SCOPES)[number];

/** `waived` is stored: delivery derives the requirements again and would re-impose one left out. */
export const NDA_DISPOSITIONS = ['required', 'waived'] as const;
export type NdaDisposition = (typeof NDA_DISPOSITIONS)[number];

export const GRANT_STATES = [
	'active',
	'expired',
	'revoked',
	'pending_acceptance',
	'unaccepted'
] as const;
export type GrantState = (typeof GRANT_STATES)[number];

/** `blocked` is derived when read, so it must never join the stored `GRANT_STATES`. */
export const GRANT_DISPLAY_STATES = [...GRANT_STATES, 'blocked'] as const;
export type GrantDisplayState = (typeof GRANT_DISPLAY_STATES)[number];
