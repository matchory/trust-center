export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

export const AUDIT_VERB_TONE = {
	activated: 'ok',
	agreement_waived: 'warn',
	approved: 'ok',
	asserted: 'ok',
	auto_send_approved: 'ok',
	variant_added: 'ok',
	assertion_exchanged: 'ok',
	code_exchanged: 'ok',
	confirmed: 'ok',
	created: 'ok',
	credential_added: 'ok',
	registered: 'ok',
	token_issued: 'ok',
	enabled: 'ok',
	invited: 'ok',
	published: 'ok',
	reallowed: 'ok',
	recorded: 'ok',
	signed_in: 'ok',
	succeeded: 'ok',
	uploaded: 'ok',

	expiring: 'warn',
	redirect_set: 'warn',
	secret_replaced: 'warn',
	archived: 'danger',
	auto_send_revoked: 'danger',
	call_refused: 'danger',
	code_exchange_refused: 'danger',
	refresh_refused: 'danger',
	access_token_refused: 'danger',
	deleted: 'danger',
	denied: 'danger',
	disabled: 'danger',
	failed: 'danger',
	login_failed: 'danger',
	login_failures_suppressed: 'danger',
	purged: 'danger',
	rejected: 'danger',
	retired: 'danger',
	credential_revoked: 'danger',
	token_revoked: 'danger',
	retracted: 'danger',
	revoked: 'danger',
	unpublished: 'danger',

	downloaded: 'info',
	generated: 'info',

	closed: 'neutral',
	info_requested: 'neutral',
	logout: 'neutral',
	pending: 'neutral',
	personal_email_notice_set: 'neutral',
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
	token_refreshed: 'neutral',
	topics_changed: 'neutral',
	translation_removed: 'neutral',
	unsubscribed: 'neutral',
	updated: 'neutral'
} as const satisfies Record<string, BadgeTone>;

export type AuditVerb = keyof typeof AUDIT_VERB_TONE;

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

export function auditTone(action: string): BadgeTone {
	const verb = action.slice(action.lastIndexOf('.') + 1);
	return verb in AUDIT_VERB_TONE ? AUDIT_VERB_TONE[verb as AuditVerb] : 'neutral';
}
