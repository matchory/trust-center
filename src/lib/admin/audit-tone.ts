/**
 * What tone an audit action reads in — spec §9.4's "per-action colour coding",
 * resolved by the action's **verb** rather than by its subject.
 *
 * `META_KEYS` declares 91 actions across 28 subject families and 31 verbs. A
 * hue per family needs 28 hues the token layer does not have; the verbs, by
 * contrast, cluster hard — 23 `updated`, 15 `created`, 14 `deleted` — and
 * answer the question an auditor scanning a ledger is actually asking, which
 * is *what happened*, not *to what*.
 *
 * Here rather than in `#lib/server/**` because a component renders it, and a
 * component may never import a server module. The unit test is what imports
 * `META_KEYS` and checks the two lists agree.
 */
export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

/**
 * Every verb in `META_KEYS`, and nothing else. Typed as an exhaustive `Record`
 * so a verb removed from this map is a compile error at every read; a verb
 * *added* to the audit vocabulary is caught by `audit-tone.test.ts`, which is
 * the direction the type system cannot see (action names are strings).
 *
 * `warn` is deliberately unused. Amber on this screen would have to mean
 * "needs attention", and nothing in an immutable ledger needs attention — A5's
 * own line is that copying a record is the only action available.
 */
export const AUDIT_VERB_TONE = {
	// Something came into being, was granted, or succeeded.
	// A grant's term started.
	activated: 'ok',
	approved: 'ok',
	asserted: 'ok',
	auto_send_approved: 'ok',
	variant_added: 'ok',
	// Claude collected an access token with an identity assertion.
	assertion_exchanged: 'ok',
	// An agent collected the tokens its person consented to.
	code_exchanged: 'ok',
	confirmed: 'ok',
	created: 'ok',
	// A credential was added to a service principal, or it was issued a token.
	credential_added: 'ok',
	token_issued: 'ok',
	enabled: 'ok',
	invited: 'ok',
	published: 'ok',
	// A person allowed a revoked auto-connected agent to connect again.
	reallowed: 'ok',
	recorded: 'ok',
	signed_in: 'ok',
	succeeded: 'ok',
	uploaded: 'ok',

	// Something was removed, refused, or failed. `archived`, `unpublished` and
	// `retired` are here with the deletions on purpose: they take something out
	// of service, and A6 draws take-down as a danger block — one word, one tone,
	// across two screens.
	archived: 'danger',
	// A person took back permission to send an answer without review.
	auto_send_revoked: 'danger',
	// An agent reached for what its person may not do.
	call_refused: 'danger',
	// A code, a refresh token or an access token this server issued,
	// presented and turned away.
	code_exchange_refused: 'danger',
	refresh_refused: 'danger',
	access_token_refused: 'danger',
	deleted: 'danger',
	denied: 'danger',
	disabled: 'danger',
	// An agent's pending action a person confirmed and that did not run.
	failed: 'danger',
	login_failed: 'danger',
	purged: 'danger',
	// An agent's pending action a person turned down, or that lapsed.
	rejected: 'danger',
	retired: 'danger',
	credential_revoked: 'danger',
	token_revoked: 'danger',
	retracted: 'danger',
	revoked: 'danger',
	unpublished: 'danger',

	// Data left the box as a file. Not an outcome and not a change — its own
	// reading, because "who exported what" is the question these two rows exist
	// to answer (`audit_export.generated`, `access_report.generated`,
	// `request_export.generated`, `document.downloaded`).
	downloaded: 'info',
	generated: 'info',

	// Routine. The bulk of the table, and it must stay quiet or the tones above
	// stop being visible at all.
	info_requested: 'neutral',
	logout: 'neutral',
	pending: 'neutral',
	personal_email_notice_set: 'neutral',
	// The refresh grace period's one extra token set. Neutral, not danger: nearly
	// every one is a client refreshing twice at once, and the row is there so a
	// theft can be traced in hindsight, not to flag every burst as one.
	refresh_reissued: 'neutral',
	requested: 'neutral',
	reviewed: 'neutral',
	references_set: 'neutral',
	reordered: 'neutral',
	framework_refs_set: 'neutral',
	logo_set: 'neutral',
	pinned: 'neutral',
	unpinned: 'neutral',
	pins_set: 'neutral',
	logo_removed: 'neutral',
	variant_deleted: 'neutral',
	response_time_set: 'neutral',
	review_set: 'neutral',
	sign_in_requested: 'neutral',
	signed_out: 'neutral',
	submitted: 'neutral',
	// Every quarter of an hour for every connected agent.
	token_refreshed: 'neutral',
	topics_changed: 'neutral',
	unsubscribed: 'neutral',
	updated: 'neutral'
} as const satisfies Record<string, BadgeTone>;

export type AuditVerb = keyof typeof AUDIT_VERB_TONE;

/**
 * The verbs a mistake in this map is expensive for, named so the test can
 * assert them rather than re-listing the map's own contents. A routine
 * `updated` rendered in danger is noise; a `purged` rendered in neutral is a
 * ledger that does not distinguish the rows somebody came for.
 */
export const DESTRUCTIVE_VERBS: readonly AuditVerb[] = [
	'archived',
	'deleted',
	'denied',
	'disabled',
	'login_failed',
	'purged',
	'retired',
	'retracted',
	'revoked'
];

/**
 * An action name's tone. Neutral for anything unrecognised, and that fallback
 * is load-bearing rather than defensive: `audit_event` is append-only and
 * never pruned, so it holds rows written by every version that ever ran —
 * including actions a later release stopped declaring. The ledger renders
 * them; it does not crash on them.
 */
export function auditTone(action: string): BadgeTone {
	const verb = action.slice(action.lastIndexOf('.') + 1);
	return verb in AUDIT_VERB_TONE ? AUDIT_VERB_TONE[verb as AuditVerb] : 'neutral';
}
