import { formatDay } from '#lib/format.ts';
import { languageName } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { channelKindLabel, endpointDisabledReason, scopeTierLabel, staffRoleLabel } from './words';
import type { AuditAction } from '#lib/server/audit/meta-keys.ts';
import type { StaffRole } from '#lib/server/auth/roles.ts';
import type { AuditVerb } from './audit-tone';

export const SUBJECT_KINDS = [
	'access_grant',
	'access_group',
	'access_request',
	'access_rule',
	'answer',
	'answer_category',
	'audit_export',
	'certification',
	'company',
	'control',
	'control_group',
	'document',
	'document_category',
	'document_file',
	'event_endpoint',
	'fact',
	'label',
	'mail',
	'nda_acceptance',
	'nda_template',
	'nda_template_version',
	'notification_channel',
	'oauth_client',
	'oauth_grant',
	'pending_action',
	'posture_statement',
	'request_export',
	'requester',
	'scim_secret',
	'chat_account',
	'scim_user',
	'service_principal',
	'setting',
	'staff',
	'stored_object',
	'subprocessor',
	'subscription',
	'update_post'
] as const;

export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/** A template per verb, not a shared frame: German moves the participle to the end. */
export const AUDIT_VERB_SENTENCE = {
	access_token_refused: m.audit_sentence_access_token_refused,
	activated: m.audit_sentence_activated,
	answers_viewed: m.audit_sentence_answers_viewed,
	approved: m.audit_sentence_approved,
	archived: m.audit_sentence_archived,
	asserted: m.audit_sentence_asserted,
	auto_send_approved: m.audit_sentence_auto_send_approved,
	auto_send_revoked: m.audit_sentence_auto_send_revoked,
	assertion_exchanged: m.audit_sentence_assertion_exchanged,
	call_refused: m.audit_sentence_call_refused,
	code_exchange_refused: m.audit_sentence_code_exchange_refused,
	code_exchanged: m.audit_sentence_code_exchanged,
	closed: m.audit_sentence_closed,
	confirmed: m.audit_sentence_confirmed,
	created: m.audit_sentence_created,
	credential_added: m.audit_sentence_credential_added,
	credential_revoked: m.audit_sentence_credential_revoked,
	deactivation_unmatched: m.audit_sentence_deactivation_unmatched,
	deleted: m.audit_sentence_deleted,
	denied: m.audit_sentence_denied,
	disabled: m.audit_sentence_disabled,
	downloaded: m.audit_sentence_downloaded,
	enabled: m.audit_sentence_enabled,
	expiring: m.audit_sentence_expiring,
	expired: m.audit_sentence_expired,
	failed: m.audit_sentence_failed,
	generated: m.audit_sentence_generated,
	info_requested: m.audit_sentence_info_requested,
	invited: m.audit_sentence_invited,
	login_failed: m.audit_sentence_login_failed,
	login_failures_suppressed: m.audit_sentence_login_failures_suppressed,
	logout: m.audit_sentence_logout,
	pending: m.audit_sentence_pending,
	personal_email_notice_set: m.audit_sentence_personal_email_notice_set,
	published: m.audit_sentence_published,
	purged: m.audit_sentence_purged,
	reallowed: m.audit_sentence_reallowed,
	recorded: m.audit_sentence_recorded,
	redirect_set: m.audit_sentence_redirect_set,
	registered: m.audit_sentence_registered,
	reordered: m.audit_sentence_reordered,
	refresh_reissued: m.audit_sentence_refresh_reissued,
	refresh_refused: m.audit_sentence_refresh_refused,
	rejected: m.audit_sentence_rejected,
	requested: m.audit_sentence_requested,
	response_time_set: m.audit_sentence_response_time_set,
	restricted_answers_set: m.audit_sentence_restricted_answers_set,
	review_due: m.audit_sentence_review_due,
	review_set: m.audit_sentence_review_set,
	retired: m.audit_sentence_retired,
	retracted: m.audit_sentence_retracted,
	resent: m.audit_sentence_resent,
	reviewed: m.audit_sentence_reviewed,
	variant_added: m.audit_sentence_variant_added,
	variant_deleted: m.audit_sentence_variant_deleted,
	references_set: m.audit_sentence_references_set,
	framework_refs_set: m.audit_sentence_framework_refs_set,
	logo_set: m.audit_sentence_logo_set,
	pinned: m.audit_sentence_pinned,
	unpinned: m.audit_sentence_unpinned,
	pins_set: m.audit_sentence_pins_set,
	logo_removed: m.audit_sentence_logo_removed,
	revoked: m.audit_sentence_revoked,
	agreement_waived: m.audit_sentence_agreement_waived,
	access_ended: m.audit_sentence_access_ended,
	linked: m.audit_sentence_linked,
	unlinked: m.audit_sentence_unlinked,
	role_changed: m.audit_sentence_role_changed,
	role_removed: m.audit_sentence_role_removed,
	secret_replaced: m.audit_sentence_secret_replaced,
	sign_in_requested: m.audit_sentence_sign_in_requested,
	signed_in: m.audit_sentence_signed_in,
	signed_out: m.audit_sentence_signed_out,
	submitted: m.audit_sentence_submitted,
	succeeded: m.audit_sentence_succeeded,
	token_issued: m.audit_sentence_token_issued,
	token_refreshed: m.audit_sentence_token_refreshed,
	token_revoked: m.audit_sentence_token_revoked,
	topics_changed: m.audit_sentence_topics_changed,
	translation_removed: m.audit_sentence_translation_removed,
	unpublished: m.audit_sentence_unpublished,
	unsubscribed: m.audit_sentence_unsubscribed,
	updated: m.audit_sentence_updated,
	uploaded: m.audit_sentence_uploaded,
	withdrawn: m.audit_sentence_withdrawn
} as const satisfies Record<AuditVerb, VerbTemplate>;

/** Threaded for the unit suite, which runs outside the request's locale storage. */
export type MessageLocale = { locale?: 'de' | 'en' };
type VerbTemplate = (p: { actor: string; subject: string }, options?: MessageLocale) => string;

interface SubjectNoun {
	named: (p: { name: string }, options?: MessageLocale) => string;
	bare: (inputs?: Record<string, never>, options?: MessageLocale) => string;
}

/** German objects are accusative: every verb template above takes one. */
export const SUBJECT_NOUN: Record<SubjectKind, SubjectNoun> = {
	access_grant: { named: m.audit_subject_access_grant_named, bare: m.audit_subject_access_grant },
	access_group: { named: m.audit_subject_access_group_named, bare: m.audit_subject_access_group },
	access_request: {
		named: m.audit_subject_access_request_named,
		bare: m.audit_subject_access_request
	},
	access_rule: { named: m.audit_subject_access_rule_named, bare: m.audit_subject_access_rule },
	answer: { named: m.audit_subject_answer_named, bare: m.audit_subject_answer },
	answer_category: {
		named: m.audit_subject_answer_category_named,
		bare: m.audit_subject_answer_category
	},
	oauth_client: {
		named: m.audit_subject_oauth_client_named,
		bare: m.audit_subject_oauth_client
	},
	oauth_grant: {
		named: m.audit_subject_oauth_grant_named,
		bare: m.audit_subject_oauth_grant
	},
	service_principal: {
		named: m.audit_subject_service_principal_named,
		bare: m.audit_subject_service_principal
	},
	scim_secret: { named: m.audit_subject_scim_secret_named, bare: m.audit_subject_scim_secret },
	chat_account: {
		named: m.audit_subject_chat_account_named,
		bare: m.audit_subject_chat_account
	},
	scim_user: { named: m.audit_subject_scim_user_named, bare: m.audit_subject_scim_user },
	pending_action: {
		named: m.audit_subject_pending_action_named,
		bare: m.audit_subject_pending_action
	},
	audit_export: { named: m.audit_subject_audit_export_named, bare: m.audit_subject_audit_export },
	certification: {
		named: m.audit_subject_certification_named,
		bare: m.audit_subject_certification
	},
	company: { named: m.audit_subject_company_named, bare: m.audit_subject_company },
	control: { named: m.audit_subject_control_named, bare: m.audit_subject_control },
	control_group: {
		named: m.audit_subject_control_group_named,
		bare: m.audit_subject_control_group
	},
	document: { named: m.audit_subject_document_named, bare: m.audit_subject_document },
	document_category: {
		named: m.audit_subject_document_category_named,
		bare: m.audit_subject_document_category
	},
	document_file: {
		named: m.audit_subject_document_file_named,
		bare: m.audit_subject_document_file
	},
	event_endpoint: {
		named: m.audit_subject_event_endpoint_named,
		bare: m.audit_subject_event_endpoint
	},
	notification_channel: {
		named: m.audit_subject_notification_channel_named,
		bare: m.audit_subject_notification_channel
	},
	fact: { named: m.audit_subject_fact_named, bare: m.audit_subject_fact },
	label: { named: m.audit_subject_label_named, bare: m.audit_subject_label },
	mail: { named: m.audit_subject_mail_named, bare: m.audit_subject_mail },
	nda_acceptance: {
		named: m.audit_subject_nda_acceptance_named,
		bare: m.audit_subject_nda_acceptance
	},
	nda_template: { named: m.audit_subject_nda_template_named, bare: m.audit_subject_nda_template },
	nda_template_version: {
		named: m.audit_subject_nda_template_version_named,
		bare: m.audit_subject_nda_template_version
	},
	posture_statement: {
		named: m.audit_subject_posture_statement_named,
		bare: m.audit_subject_posture_statement
	},
	request_export: {
		named: m.audit_subject_request_export_named,
		bare: m.audit_subject_request_export
	},
	requester: { named: m.audit_subject_requester_named, bare: m.audit_subject_requester },
	setting: { named: m.audit_subject_setting_named, bare: m.audit_subject_setting },
	staff: { named: m.audit_subject_staff_named, bare: m.audit_subject_staff },
	stored_object: {
		named: m.audit_subject_stored_object_named,
		bare: m.audit_subject_stored_object
	},
	subprocessor: { named: m.audit_subject_subprocessor_named, bare: m.audit_subject_subprocessor },
	subscription: { named: m.audit_subject_subscription_named, bare: m.audit_subject_subscription },
	update_post: { named: m.audit_subject_update_post_named, bare: m.audit_subject_update_post }
};

export const DETAIL = {
	changed: {
		metaKey: 'changed',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_changed({ count: countOf(value) }, options)
	},
	documentCount: {
		metaKey: 'documentCount',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_document_count({ count: countOf(value) }, options)
	},
	eventsPseudonymized: {
		metaKey: 'eventsPseudonymized',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_events_pseudonymized({ count: countOf(value) }, options)
	},
	filename: {
		metaKey: 'filename',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_filename({ filename: String(value) }, options)
	},
	locales: {
		metaKey: 'locales',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_locales(
				{
					locales: (Array.isArray(value) ? value : [value])
						.map((locale) => languageName(String(locale), options?.locale ?? getLocale()))
						.join(', ')
				},
				options
			)
	},
	objectCount: {
		metaKey: 'objectCount',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_object_count({ count: countOf(value) }, options)
	},
	pattern: {
		metaKey: 'pattern',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_pattern({ pattern: String(value) }, options)
	},
	reason: {
		metaKey: 'reason',
		render: (value: unknown, options?: MessageLocale) => reasonClause(String(value), options)
	},
	scope: {
		metaKey: 'scope',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_scope({ scope: String(value) }, options)
	},
	role: {
		metaKey: 'role',
		render: (value: unknown, options?: MessageLocale) =>
			value === 'admin' || value === 'approver' || value === 'contributor'
				? staffRoleLabel(value, options)
				: m.audit_detail_role({ role: String(value) }, options)
	},
	roleChange: {
		metaKey: 'to',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_role_change({ role: staffRoleLabel(value as StaffRole, options) }, options)
	},
	rowCount: {
		metaKey: 'rowCount',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_row_count({ count: countOf(value) }, options)
	},
	termDays: {
		metaKey: 'termDays',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_term_days({ count: countOf(value) }, options)
	},
	tiers: {
		metaKey: 'tiers',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_tiers(
				{
					tiers: Array.isArray(value)
						? value
								.map((tier) =>
									tier === 'request' || tier === 'nda'
										? scopeTierLabel(tier, options)
										: String(tier)
								)
								.join(', ')
						: listOf(value)
				},
				options
			)
	},
	topicCount: {
		metaKey: 'topicCount',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_topic_count({ count: countOf(value) }, options)
	},
	validUntil: {
		metaKey: 'validUntil',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_valid_until(
				{ date: formatDay(new Date(String(value)), options?.locale ?? getLocale()) },
				options
			)
	},
	version: {
		metaKey: 'version',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_version({ version: String(value) }, options)
	},
	agreementVersion: {
		metaKey: 'version',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_agreement_version({ version: String(value) }, options)
	}
} as const satisfies Record<
	string,
	{ metaKey: string; render: (value: unknown, options?: MessageLocale) => string }
>;

export type DetailKey = keyof typeof DETAIL;

function metaOf(meta: unknown): Record<string, unknown> {
	return typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : {};
}

const REASON = {
	agreement_not_accepted: m.audit_reason_agreement_not_accepted,
	requester_erased: m.audit_reason_requester_erased,
	idp_error: m.audit_reason_idp_error,
	state_mismatch: m.audit_reason_state_mismatch,
	code_exchange_failed: m.audit_reason_code_exchange_failed,
	missing_claims: m.audit_reason_missing_claims,
	scim_inactive: m.audit_reason_scim_inactive,
	missing_username: m.audit_reason_missing_username,
	no_role: m.audit_reason_no_role,
	disabled: m.audit_reason_disabled,
	scim_deactivated: m.audit_reason_scim_deactivated,
	scim_reactivated: m.audit_reason_scim_reactivated,
	client_changed: m.audit_reason_client_changed,
	client_deleted: m.audit_reason_client_deleted,
	code_reused: m.audit_reason_code_reused,
	refresh_reused: m.audit_reason_refresh_reused,
	refresh_reused_in_grace: m.audit_reason_refresh_reused_in_grace,
	grant_revoked: m.audit_reason_grant_revoked,
	code_expired: m.audit_reason_code_expired,
	refresh_expired: m.audit_reason_refresh_expired,
	wrong_client: m.audit_reason_wrong_client,
	wrong_redirect: m.audit_reason_wrong_redirect,
	wrong_resource: m.audit_reason_wrong_resource,
	wrong_verifier: m.audit_reason_wrong_verifier,
	person_disabled: m.audit_reason_person_disabled,
	principal_disabled: m.audit_reason_principal_disabled,
	credential_revoked: m.audit_reason_credential_revoked,
	credential_expired: m.audit_reason_credential_expired,
	sign_in_lapsed: m.audit_reason_sign_in_lapsed
} as const satisfies Record<string, SubjectNoun['bare']>;

/** What the system gives as a `reason`; the log can hold others. */
export type AuditReason = keyof typeof REASON;

function reasonClause(reason: string, options?: MessageLocale): string {
	const explain = (REASON as Record<string, SubjectNoun['bare']>)[reason];
	if (explain) {
		return m.audit_detail_reason_code(
			{ explanation: explain(undefined, options), reason },
			options
		);
	}

	return m.audit_detail_reason({ reason: endpointDisabledReason(reason, options) }, options);
}

function countOf(value: unknown): number {
	const count = Number(value);
	return Number.isFinite(count) ? count : 0;
}

function listOf(value: unknown): string {
	return Array.isArray(value) ? value.join(', ') : String(value);
}

export type NameSource =
	| { readonly from: 'meta'; readonly key: string; readonly fallback?: string }
	| { readonly from: 'id' }
	/** Resolved server-side: requester personal data may not be in the event's `meta`. */
	| { readonly from: 'lookup' }
	| { readonly from: 'none' };

export type LookupKind =
	'access_grant' | 'access_request' | 'document' | 'document_file' | 'service_principal';

/** `kind` is what the sentence reads as, which is not always the row's `subject_type`. */
export type SubjectSpec = { readonly detail?: DetailKey } & (
	| { readonly kind: LookupKind; readonly name: NameSource }
	| { readonly kind: SubjectKind; readonly name: Exclude<NameSource, { from: 'lookup' }> }
);

const meta = (key: string, fallback?: string) =>
	({ from: 'meta', key, ...(fallback && { fallback }) }) as const;
const named = meta('name', 'slug');
const nameOnly = meta('name');
const id = { from: 'id' } as const;
const lookup = { from: 'lookup' } as const;
const none = { from: 'none' } as const;

export const AUDIT_SUBJECT: Record<string, SubjectSpec> = {
	'access_request.submitted': { kind: 'access_request', name: lookup, detail: 'documentCount' },
	'access_request.pending': { kind: 'access_request', name: lookup },
	'access_request.approved': { kind: 'access_request', name: lookup, detail: 'tiers' },
	'access_request.denied': { kind: 'access_request', name: lookup, detail: 'tiers' },
	'access_request.info_requested': { kind: 'access_request', name: lookup },
	'access_request.closed': { kind: 'access_request', name: lookup },

	'access_grant.invited': { kind: 'access_grant', name: lookup, detail: 'termDays' },
	'access_grant.revoked': { kind: 'access_grant', name: lookup },
	'access_grant.agreement_waived': { kind: 'access_grant', name: lookup },
	'access_grant.activated': { kind: 'access_grant', name: lookup, detail: 'termDays' },
	'access_grant.closed': { kind: 'access_grant', name: lookup, detail: 'reason' },
	'requester.sign_in_requested': { kind: 'requester', name: none },
	'requester.signed_in': { kind: 'requester', name: none },
	'requester.answers_viewed': { kind: 'requester', name: none, detail: 'tiers' },
	'requester.signed_out': { kind: 'requester', name: none },
	'requester.purged': { kind: 'requester', name: none, detail: 'eventsPseudonymized' },

	'access_rule.created': { kind: 'access_rule', name: meta('pattern') },
	'access_rule.updated': { kind: 'access_rule', name: meta('pattern') },
	'access_rule.deleted': { kind: 'access_rule', name: meta('pattern') },

	'label.created': { kind: 'label', name: meta('key') },
	'label.updated': { kind: 'label', name: meta('name') },
	'label.deleted': { kind: 'label', name: none },
	'api.fact.asserted': { kind: 'label', name: meta('label'), detail: 'pattern' },
	'api.fact.retracted': { kind: 'label', name: meta('label'), detail: 'pattern' },
	// `subject_id` is the label's, but the action deletes facts, not the label.
	'api.fact.deleted': { kind: 'fact', name: meta('pattern') },

	'oauth_client.registered': { kind: 'oauth_client', name: meta('name') },
	'oauth_client.secret_replaced': { kind: 'oauth_client', name: meta('name') },
	'oauth_client.redirect_set': { kind: 'oauth_client', name: meta('name') },
	'oauth_client.deleted': { kind: 'oauth_client', name: meta('name') },
	'oauth_grant.created': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.revoked': { kind: 'oauth_grant', name: meta('clientHost'), detail: 'reason' },
	'oauth_grant.reallowed': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.assertion_exchanged': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.refresh_reissued': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.denied': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.code_exchanged': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.code_exchange_refused': {
		kind: 'oauth_grant',
		name: meta('clientHost'),
		detail: 'reason'
	},
	'oauth_grant.token_refreshed': { kind: 'oauth_grant', name: meta('clientHost') },
	'oauth_grant.refresh_refused': {
		kind: 'oauth_grant',
		name: meta('clientHost'),
		detail: 'reason'
	},
	'oauth_grant.access_token_refused': {
		kind: 'oauth_grant',
		name: meta('clientHost'),
		detail: 'reason'
	},
	'service_principal.created': { kind: 'service_principal', name: meta('name') },
	'service_principal.updated': { kind: 'service_principal', name: meta('name') },
	'service_principal.disabled': { kind: 'service_principal', name: lookup },
	'service_principal.enabled': { kind: 'service_principal', name: lookup },
	'service_principal.credential_added': { kind: 'service_principal', name: lookup },
	'service_principal.credential_revoked': { kind: 'service_principal', name: lookup },
	'service_principal.token_issued': { kind: 'service_principal', name: lookup },
	'service_principal.token_revoked': { kind: 'service_principal', name: lookup },
	'service_principal.access_token_refused': {
		kind: 'service_principal',
		name: lookup,
		detail: 'reason'
	},
	'mail.resent': { kind: 'mail', name: none },
	'scim_secret.created': { kind: 'scim_secret', name: none },
	'scim_secret.revoked': { kind: 'scim_secret', name: none },
	'scim_user.deactivation_unmatched': { kind: 'scim_user', name: meta('userName') },
	'mcp.call_refused': { kind: 'oauth_grant', name: meta('clientHost') },
	'api_v2.call_refused': { kind: 'oauth_grant', name: meta('clientHost'), detail: 'scope' },
	'pending_action.confirmed': { kind: 'pending_action', name: meta('operation') },
	'pending_action.failed': { kind: 'pending_action', name: meta('operation') },
	'pending_action.rejected': { kind: 'pending_action', name: meta('operation') },

	'access_group.created': { kind: 'access_group', name: named },
	'access_group.updated': { kind: 'access_group', name: named },
	'access_group.translation.updated': { kind: 'access_group', name: nameOnly, detail: 'locales' },
	'access_group.translation_removed': { kind: 'access_group', name: nameOnly, detail: 'locales' },
	'access_group.deleted': { kind: 'access_group', name: named, detail: 'documentCount' },
	'access_group.reordered': { kind: 'access_group', name: none },
	'access_group.members.updated': { kind: 'access_group', name: named },

	'document.created': { kind: 'document', name: named },
	'document.review_due': { kind: 'document', name: lookup },
	'document.reviewed': { kind: 'document', name: lookup },
	'document.updated': { kind: 'document', name: named },
	'document.translation.updated': { kind: 'document', name: lookup, detail: 'locales' },
	'document.translation_removed': { kind: 'document', name: lookup, detail: 'locales' },
	'document.published': { kind: 'document', name: lookup },
	'document.archived': { kind: 'document', name: lookup },
	'document.unpublished': { kind: 'document', name: lookup },
	'document.deleted': { kind: 'document', name: nameOnly },
	'document.expiring': { kind: 'document_file', name: lookup, detail: 'validUntil' },
	'document.expired': { kind: 'document_file', name: lookup, detail: 'validUntil' },
	'document.downloaded': { kind: 'document_file', name: lookup, detail: 'version' },
	'document_file.uploaded': { kind: 'document_file', name: lookup, detail: 'filename' },
	'document_file.deleted': { kind: 'document_file', name: lookup },
	'document.reordered': { kind: 'document_category', name: nameOnly },
	'document.pinned': { kind: 'document', name: named },
	'document.unpinned': { kind: 'document', name: named },
	'document.pins_set': { kind: 'document', name: none },
	'stored_object.deleted': { kind: 'stored_object', name: none, detail: 'objectCount' },
	'document_category.created': { kind: 'document_category', name: named },
	'document_category.updated': { kind: 'document_category', name: nameOnly },
	'document_category.translation_removed': {
		kind: 'document_category',
		name: nameOnly,
		detail: 'locales'
	},
	'document_category.deleted': { kind: 'document_category', name: nameOnly },
	'document_category.reordered': { kind: 'document_category', name: none },

	'answer_category.created': { kind: 'answer_category', name: named },
	'answer_category.updated': { kind: 'answer_category', name: nameOnly },
	'answer_category.translation_removed': {
		kind: 'answer_category',
		name: nameOnly,
		detail: 'locales'
	},
	'answer_category.deleted': { kind: 'answer_category', name: nameOnly },
	'answer_category.reordered': { kind: 'answer_category', name: none },
	'answer.created': { kind: 'answer', name: named },
	'answer.updated': { kind: 'answer', name: named },
	'answer.published': { kind: 'answer', name: named },
	'answer.withdrawn': { kind: 'answer', name: named },
	'answer.reviewed': { kind: 'answer', name: nameOnly },
	'answer.auto_send_approved': { kind: 'answer', name: nameOnly },
	'answer.auto_send_revoked': { kind: 'answer', name: nameOnly },
	'answer.variant_added': { kind: 'answer', name: nameOnly },
	'answer.variant_deleted': { kind: 'answer', name: nameOnly },
	'answer.references_set': { kind: 'answer', name: nameOnly },
	'answer.framework_refs_set': { kind: 'answer', name: nameOnly },
	'answer.translation.updated': { kind: 'answer', name: nameOnly, detail: 'locales' },
	'answer.translation_removed': { kind: 'answer', name: nameOnly, detail: 'locales' },
	'answer.deleted': { kind: 'answer', name: nameOnly },
	'answer.reordered': { kind: 'answer_category', name: nameOnly },

	'certification.expiring': { kind: 'certification', name: named, detail: 'validUntil' },
	'certification.expired': { kind: 'certification', name: named, detail: 'validUntil' },
	'certification.created': { kind: 'certification', name: named },
	'certification.review_due': { kind: 'certification', name: nameOnly },
	'certification.reviewed': { kind: 'certification', name: nameOnly },
	'certification.updated': { kind: 'certification', name: named },
	'certification.published': { kind: 'certification', name: named },
	'certification.withdrawn': { kind: 'certification', name: named },
	'certification.translation.updated': { kind: 'certification', name: nameOnly, detail: 'locales' },
	'certification.translation_removed': { kind: 'certification', name: nameOnly, detail: 'locales' },
	'certification.deleted': { kind: 'certification', name: nameOnly },
	'certification.reordered': { kind: 'certification', name: none },

	'control.created': { kind: 'control', name: named },
	'control.review_due': { kind: 'control', name: nameOnly },
	'control.reviewed': { kind: 'control', name: nameOnly },
	'control.updated': { kind: 'control', name: named },
	'control.published': { kind: 'control', name: named },
	'control.withdrawn': { kind: 'control', name: named },
	'control.translation.updated': { kind: 'control', name: nameOnly, detail: 'locales' },
	'control.translation_removed': { kind: 'control', name: nameOnly, detail: 'locales' },
	'control.deleted': { kind: 'control', name: nameOnly },
	'control_group.created': { kind: 'control_group', name: named },
	'control_group.updated': { kind: 'control_group', name: nameOnly },
	'control_group.translation_removed': { kind: 'control_group', name: nameOnly, detail: 'locales' },
	'control.reordered': { kind: 'control_group', name: nameOnly },
	'control_group.deleted': { kind: 'control_group', name: nameOnly },
	'control_group.reordered': { kind: 'control_group', name: none },

	'posture.created': { kind: 'posture_statement', name: named },
	'posture.updated': { kind: 'posture_statement', name: named },
	'posture.published': { kind: 'posture_statement', name: named },
	'posture.withdrawn': { kind: 'posture_statement', name: named },
	'posture.translation.updated': { kind: 'posture_statement', name: nameOnly, detail: 'locales' },
	'posture.translation_removed': { kind: 'posture_statement', name: nameOnly, detail: 'locales' },
	'posture.deleted': { kind: 'posture_statement', name: nameOnly },
	'posture.reordered': { kind: 'posture_statement', name: none },

	'subprocessor.created': { kind: 'subprocessor', name: named },
	'subprocessor.review_due': { kind: 'subprocessor', name: nameOnly },
	'subprocessor.reviewed': { kind: 'subprocessor', name: nameOnly },
	'subprocessor.updated': { kind: 'subprocessor', name: named },
	'subprocessor.published': { kind: 'subprocessor', name: named },
	'subprocessor.withdrawn': { kind: 'subprocessor', name: named },
	'subprocessor.translation.updated': { kind: 'subprocessor', name: nameOnly, detail: 'locales' },
	'subprocessor.translation_removed': { kind: 'subprocessor', name: nameOnly, detail: 'locales' },
	'subprocessor.deleted': { kind: 'subprocessor', name: nameOnly },
	'subprocessor.reordered': { kind: 'subprocessor', name: none },
	'subprocessor.logo_set': { kind: 'subprocessor', name: nameOnly },
	'subprocessor.logo_removed': { kind: 'subprocessor', name: nameOnly },

	'update.created': { kind: 'update_post', name: named },
	'update.updated': { kind: 'update_post', name: named },
	'update.published': { kind: 'update_post', name: named },
	'update.withdrawn': { kind: 'update_post', name: named },
	'update.translation.updated': { kind: 'update_post', name: nameOnly, detail: 'locales' },
	'update.translation_removed': { kind: 'update_post', name: nameOnly, detail: 'locales' },
	'update.deleted': { kind: 'update_post', name: nameOnly },

	'nda_template.created': { kind: 'nda_template', name: named },
	'nda_template.updated': { kind: 'nda_template', name: named },
	'nda_template.translation.updated': { kind: 'nda_template', name: nameOnly, detail: 'locales' },
	'nda_template.translation_removed': { kind: 'nda_template', name: nameOnly, detail: 'locales' },
	'nda_template_version.created': { kind: 'nda_template_version', name: meta('version') },
	'nda_template_version.updated': {
		kind: 'nda_template_version',
		name: none,
		detail: 'locales'
	},
	'nda_template_version.translation_removed': {
		kind: 'nda_template_version',
		name: none,
		detail: 'locales'
	},
	'nda_template_version.published': { kind: 'nda_template_version', name: none },
	'nda_template_version.retired': { kind: 'nda_template_version', name: meta('version') },
	'nda_acceptance.recorded': { kind: 'nda_acceptance', name: none },
	'nda_record.downloaded': {
		kind: 'nda_template',
		name: meta('slug'),
		detail: 'agreementVersion'
	},

	'access_report.generated': { kind: 'company', name: id },
	'audit_export.generated': { kind: 'audit_export', name: none, detail: 'rowCount' },
	'request_export.generated': { kind: 'request_export', name: none, detail: 'rowCount' },

	'settings.access.updated': { kind: 'setting', name: id },
	'settings.access.response_time_set': { kind: 'setting', name: id },
	'settings.access.personal_email_notice_set': { kind: 'setting', name: id },
	'settings.access.restricted_answers_set': { kind: 'setting', name: id },
	'settings.agents.review_set': { kind: 'setting', name: id },
	'settings.branding.updated': { kind: 'setting', name: id, detail: 'changed' },

	// The URL stays out of the event and of this map: it can carry a secret.
	'event_endpoint.created': { kind: 'event_endpoint', name: meta('name') },
	'event_endpoint.updated': { kind: 'event_endpoint', name: meta('name') },
	'event_endpoint.deleted': { kind: 'event_endpoint', name: meta('name') },
	'event_endpoint.disabled': { kind: 'event_endpoint', name: meta('name'), detail: 'reason' },

	'notification_channel.created': { kind: 'notification_channel', name: meta('name') },
	'notification_channel.updated': { kind: 'notification_channel', name: meta('name') },
	'notification_channel.deleted': { kind: 'notification_channel', name: meta('name') },
	'notification_channel.disabled': {
		kind: 'notification_channel',
		name: meta('name'),
		detail: 'reason'
	},

	'subscription.requested': { kind: 'subscription', name: none, detail: 'topicCount' },
	'subscription.confirmed': { kind: 'subscription', name: none },
	'subscription.topics_changed': { kind: 'subscription', name: none, detail: 'topicCount' },
	'subscription.unsubscribed': { kind: 'subscription', name: none },

	'staff.login_failed': { kind: 'staff', name: none, detail: 'reason' },
	'staff.login_failures_suppressed': { kind: 'staff', name: none },
	'staff.login.denied': { kind: 'staff', name: none, detail: 'reason' },
	'staff.login.succeeded': { kind: 'staff', name: none, detail: 'role' },
	'staff.logout': { kind: 'staff', name: none },

	'staff.access_ended': { kind: 'staff', name: none },
	'chat_account.linked': { kind: 'chat_account', name: none },
	'chat_account.unlinked': { kind: 'chat_account', name: none },
	'staff.disabled': { kind: 'staff', name: none, detail: 'reason' },
	'staff.enabled': { kind: 'staff', name: none, detail: 'reason' },
	'staff.role_changed': { kind: 'staff', name: none, detail: 'roleChange' },
	'staff.role_removed': { kind: 'staff', name: none }
} satisfies Record<AuditAction, SubjectSpec>;

/** Consulted first, for actions their verb's shared template would misstate. */
const AUDIT_ACTION_SENTENCE: Record<string, VerbTemplate> = {
	'staff.login.denied': m.audit_sentence_action_staff_login_denied,
	'access_grant.invited': m.audit_sentence_action_access_grant_invited,
	'access_request.submitted': m.audit_sentence_action_access_request_submitted,
	'nda_acceptance.recorded': m.audit_sentence_action_nda_acceptance_recorded,
	'control.reordered': m.audit_sentence_action_control_reordered,
	'answer.reordered': m.audit_sentence_action_answer_reordered,
	'certification.reordered': m.audit_sentence_action_certification_reordered,
	'subprocessor.reordered': m.audit_sentence_action_subprocessor_reordered,
	'posture.reordered': m.audit_sentence_action_posture_reordered,
	'document.reordered': m.audit_sentence_action_document_reordered,
	'control_group.reordered': m.audit_sentence_action_control_group_reordered,
	'document_category.reordered': m.audit_sentence_action_document_category_reordered,
	'answer_category.reordered': m.audit_sentence_action_answer_category_reordered,
	'access_group.reordered': m.audit_sentence_action_access_group_reordered,
	'access_group.members.updated': m.audit_sentence_action_access_group_members_updated
} satisfies Partial<Record<AuditAction, VerbTemplate>>;

const AGENT_ACTION_SENTENCE: Record<string, VerbTemplate> = {
	'oauth_grant.code_exchanged': m.audit_sentence_agent_code_exchanged,
	'oauth_grant.token_refreshed': m.audit_sentence_agent_token_refreshed,
	'oauth_grant.assertion_exchanged': m.audit_sentence_agent_assertion_exchanged,
	'oauth_grant.revoked': m.audit_sentence_agent_revoked,
	'mcp.call_refused': m.audit_sentence_agent_call_refused,
	'api_v2.call_refused': m.audit_sentence_agent_call_refused
} satisfies Partial<Record<AuditAction, VerbTemplate>>;

const SERVICE_ACTION_SENTENCE: Record<string, VerbTemplate> = {
	'api_v2.call_refused': m.audit_sentence_service_call_refused
} satisfies Partial<Record<AuditAction, VerbTemplate>>;

/** Decided by an access rule: the event's actor is the requester whose click ran it. */
const RULE_DECISION_SENTENCE: Record<string, VerbTemplate> = {
	'access_request.approved': m.audit_sentence_rule_approved,
	'access_request.denied': m.audit_sentence_rule_denied
} satisfies Partial<Record<AuditAction, VerbTemplate>>;

const SETTING_NAME: Record<string, (inputs?: Record<string, never>, o?: MessageLocale) => string> =
	{
		access: m.admin_access_settings,
		branding: m.admin_branding
	};

const ERASED_SUBJECT: Partial<Record<SubjectKind, SubjectNoun['bare']>> = {
	access_request: m.audit_subject_access_request_erased,
	access_grant: m.audit_subject_access_grant_erased
};

export interface AuditName {
	readonly label: string | null;
	readonly erased: boolean;
}

export type AuditNames = Record<string, AuditName>;

export interface SentenceRow {
	readonly action: string;
	readonly actorType: string;
	readonly actorId: string | null;
	readonly subjectType: string | null;
	readonly subjectId: string | null;
	readonly actorClientHost?: string | null;
	readonly meta: unknown;
}

const ACTOR_NOUN: Record<string, (inputs?: Record<string, never>, o?: MessageLocale) => string> = {
	staff: m.audit_actor_staff,
	'staff-unresolved': m.audit_actor_staff_unresolved,
	requester: m.audit_actor_requester,
	subscriber: m.audit_actor_subscriber,
	system: m.audit_actor_system,
	service: m.audit_actor_service,
	scim: m.audit_actor_scim
};

/** No `subscriber`: that address is personal data `purgeRequester` does not reach. */
export const ACTOR_LOOKUP: Record<string, 'staff' | 'requester' | 'service_principal'> = {
	staff: 'staff',
	requester: 'requester',
	service: 'service_principal'
};

/** Marks a name, which keeps its own first letter where a sentence opens with it. */
const NAME = '\ue000';

function sentenceCase(sentence: string): string {
	const cased = sentence.startsWith(NAME)
		? sentence
		: sentence.charAt(0).toUpperCase() + sentence.slice(1);
	return cased.replaceAll(NAME, '');
}

function actorName(row: SentenceRow, names: AuditNames, options?: MessageLocale): string {
	const table = ACTOR_LOOKUP[row.actorType];
	const resolved = table && row.actorId ? names[`${table}:${row.actorId}`] : undefined;
	if (resolved?.label) return NAME + resolved.label;

	return (ACTOR_NOUN[row.actorType] ?? m.audit_actor_system)(undefined, options);
}

function subjectPhrase(
	spec: SubjectSpec,
	row: SentenceRow,
	names: AuditNames,
	options?: MessageLocale
): string {
	const noun = SUBJECT_NOUN[spec.kind];

	if (spec.name.from === 'lookup') {
		const resolved = names[`${spec.kind}:${row.subjectId}`];
		// Before the label: a purged requester still resolves, and its address must not be shown.
		if (resolved?.erased) {
			return (ERASED_SUBJECT[spec.kind] ?? m.audit_subject_erased)(undefined, options);
		}
		if (resolved?.label) return noun.named({ name: NAME + resolved.label }, options);
		return noun.bare(undefined, options);
	}

	if (spec.name.from === 'meta') {
		const recorded = metaOf(row.meta);
		const value =
			recorded[spec.name.key] ?? (spec.name.fallback ? recorded[spec.name.fallback] : undefined);
		return value === undefined || value === null
			? noun.bare(undefined, options)
			: noun.named({ name: NAME + String(value) }, options);
	}

	if (spec.name.from === 'id' && row.subjectId) {
		const word = spec.kind === 'setting' ? SETTING_NAME[row.subjectId] : undefined;
		return noun.named({ name: word ? word(undefined, options) : NAME + row.subjectId }, options);
	}

	return noun.bare(undefined, options);
}

function detailClause(key: DetailKey, meta: unknown, options?: MessageLocale): string | null {
	const value = metaOf(meta)[DETAIL[key].metaKey];
	if (value === undefined || value === null) return null;
	// A request by tier or group names no documents.
	if (key === 'documentCount' && countOf(value) === 0) return null;

	return DETAIL[key].render(value, options);
}

/** The log keeps actions later releases dropped, so an unknown one renders instead of throwing. */
export function auditSubjectSentence(
	row: SentenceRow,
	names: AuditNames,
	options?: MessageLocale
): string {
	const agentHost = row.actorType === 'staff' ? row.actorClientHost : null;
	const person = actorName(row, names, options);
	const via = metaOf(row.meta).via;
	const service = via === 'slack' || via === 'teams' ? channelKindLabel(via) : null;
	const actor = agentHost
		? m.audit_actor_agent_of({ person, host: agentHost }, options)
		: service
			? m.audit_actor_via({ person, service }, options)
			: person;
	const spec = AUDIT_SUBJECT[row.action];
	const verb = row.action.slice(row.action.lastIndexOf('.') + 1);
	const template =
		(agentHost ? AGENT_ACTION_SENTENCE[row.action] : undefined) ??
		(row.actorType === 'service' ? SERVICE_ACTION_SENTENCE[row.action] : undefined) ??
		(row.actorType === 'requester' ? RULE_DECISION_SENTENCE[row.action] : undefined) ??
		AUDIT_ACTION_SENTENCE[row.action] ??
		AUDIT_VERB_SENTENCE[verb as AuditVerb];

	if (!spec || !template) {
		return sentenceCase(m.audit_sentence_unknown({ actor, action: row.action }, options));
	}

	const sentence = sentenceCase(
		template({ actor, subject: subjectPhrase(spec, row, names, options) }, options)
	);
	const detail = spec.detail ? detailClause(spec.detail, row.meta, options) : null;

	return detail ? `${sentence} — ${detail}` : sentence;
}
