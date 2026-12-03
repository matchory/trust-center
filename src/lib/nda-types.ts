/**
 * Whether an NDA acceptance is valid for the person who clicked, or for
 * everyone at their company domain. Here rather than in
 * `server/nda/settings.ts` because the settings form renders one radio per
 * scope, and a component may not import a server module — the same reason
 * `access-types.ts` holds `SCOPE_TIERS` instead of `server/access/scope.ts`.
 */
export const ACCEPTANCE_SCOPES = ['person', 'domain'] as const;
export type AcceptanceScope = (typeof ACCEPTANCE_SCOPES)[number];

/**
 * A grant's five states. Here rather than in `server/access/grants.ts` because
 * admin components render a badge per state and a component may not import a
 * server module — the same reason `SCOPE_TIERS` lives in `access-types.ts`
 * instead of `server/access/scope.ts`.
 */
/**
 * What an approver decided about one agreement the scope proposed. `waived` is
 * a stored disposition rather than an omission, because §7.3 re-derives what a
 * document requires at delivery: a requirement left out of the record would be
 * silently re-imposed there, and the bypass would do nothing.
 *
 * Here rather than in `server/nda/requirements.ts` because the decision form
 * renders one control per disposition, and a component may not import a server
 * module.
 */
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

/**
 * What a grant's row may *say*, which is not what the database stores.
 *
 * `blocked` is derived at read time — a live grant whose required agreement has
 * no effective version under the currently enabled locales (spec §4). It is not
 * a member of `GRANT_STATES` and must not become one: `recordRequirements`
 * refuses a decision whose agreement cannot render, so no row is ever written
 * in this state. It is a reading of two tables, and widening the stored enum
 * would invite a writer.
 */
export const GRANT_DISPLAY_STATES = [...GRANT_STATES, 'blocked'] as const;
export type GrantDisplayState = (typeof GRANT_DISPLAY_STATES)[number];
