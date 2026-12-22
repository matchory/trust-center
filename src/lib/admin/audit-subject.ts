/**
 * What an audit event was *about*, as a sentence — spec §9.4's SUBJECT column,
 * which A5 draws as `l.reiter revoked s.oyelaran@zollern.example` where the
 * build drew a subject type over a raw uuid.
 *
 * Here rather than in `#lib/server/**` for the same reason `audit-tone.ts` is:
 * a component renders it, and a component may never import a server module.
 * `tests/unit/audit-subject.test.ts` is what imports `META_KEYS` and holds the
 * line the type system cannot see — action names are strings, so a *new* action
 * type-checks fine and would render the unknown-action fallback forever.
 *
 * ## Where a name comes from
 *
 * Three sources, and which one an action uses is decided by what spec §10
 * permits the event to hold rather than by preference:
 *
 * - **`meta`, frozen at write time** — 39 of the 91 actions. `access_rule.*`
 *   carries `pattern`, `api_token.created` carries `name`, every content family
 *   carries `slug`. This is the name **as it read on the day**, which is
 *   strictly better than a join: `access/attribution.ts` makes exactly this
 *   argument about which rule decided a request, and it holds here.
 * - **`subject_id` itself** — `access_report.generated`'s subject is a company
 *   domain and `settings.*.updated`'s is a settings key. Already readable.
 * - **A lookup** — every requester-shaped subject, plus `staff`, plus the
 *   document families. Requester personal data appears in `audit_event` only in
 *   `ip`, `ua` and `actor_id` (the three columns erasure may clear), so a
 *   sentence naming a requester **cannot** read the address out of the event.
 *   It joins for it from an id, in `#lib/server/audit/subject-names.ts`.
 *   Widening `meta` instead would put an address into a column that can never
 *   be corrected, which is the thing the audit design is built not to do.
 *
 * And a fourth non-source: **nothing**. A `label.deleted` declares no keys and
 * its row is gone, so `k.ito deleted a label` is the whole honest sentence.
 */
import { languageName } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { endpointDisabledReason, scopeTierLabel, staffRoleLabel } from './words';
import type { AuditVerb } from './audit-tone';

/**
 * The kinds of thing an audit event can be about, as a closed union.
 *
 * Not read from `audit_event.subject_type` at runtime, because nothing in this
 * codebase declares that column's vocabulary — `META_KEYS` keys on actions, so
 * actions are the only key space an exhaustiveness test can hold a line on.
 * Each `AUDIT_SUBJECT` entry declares its kind instead, and that one
 * declaration does two jobs: it picks the noun, and it tells the resolver which
 * table to probe when the event is forbidden to carry the name itself.
 */
export const SUBJECT_KINDS = [
	'access_grant',
	'access_group',
	'access_request',
	'access_rule',
	'answer',
	'answer_category',
	'api_token',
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
	'nda_acceptance',
	'nda_template',
	'nda_template_version',
	'oauth_grant',
	'pending_action',
	'posture_statement',
	'request_export',
	'requester',
	'scim_secret',
	'service_principal',
	'setting',
	'staff',
	'stored_object',
	'subprocessor',
	'subscription',
	'update_post'
] as const;

export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/**
 * One sentence template per verb, rather than one frame with a `{verb}` slot.
 *
 * German moves the participle to the end — `{actor} hat {subject} widerrufen` —
 * so the word order is part of the translation and a shared frame cannot carry
 * it. A template need not use both slots: `requester.signed_in`'s subject *is*
 * its actor, and naming it twice would be noise.
 *
 * Typed against `AuditVerb`, so a verb removed from the tone map is a compile
 * error here; a verb *added* is caught by this file's unit test, which is the
 * direction the type system cannot see.
 */
export const AUDIT_VERB_SENTENCE = {
	access_token_refused: m.audit_sentence_access_token_refused,
	activated: m.audit_sentence_activated,
	approved: m.audit_sentence_approved,
	archived: m.audit_sentence_archived,
	asserted: m.audit_sentence_asserted,
	auto_send_approved: m.audit_sentence_auto_send_approved,
	auto_send_revoked: m.audit_sentence_auto_send_revoked,
	assertion_exchanged: m.audit_sentence_assertion_exchanged,
	call_refused: m.audit_sentence_call_refused,
	code_exchange_refused: m.audit_sentence_code_exchange_refused,
	code_exchanged: m.audit_sentence_code_exchanged,
	confirmed: m.audit_sentence_confirmed,
	created: m.audit_sentence_created,
	credential_added: m.audit_sentence_credential_added,
	credential_revoked: m.audit_sentence_credential_revoked,
	deleted: m.audit_sentence_deleted,
	denied: m.audit_sentence_denied,
	disabled: m.audit_sentence_disabled,
	downloaded: m.audit_sentence_downloaded,
	enabled: m.audit_sentence_enabled,
	failed: m.audit_sentence_failed,
	generated: m.audit_sentence_generated,
	info_requested: m.audit_sentence_info_requested,
	invited: m.audit_sentence_invited,
	login_failed: m.audit_sentence_login_failed,
	logout: m.audit_sentence_logout,
	pending: m.audit_sentence_pending,
	personal_email_notice_set: m.audit_sentence_personal_email_notice_set,
	published: m.audit_sentence_published,
	purged: m.audit_sentence_purged,
	reallowed: m.audit_sentence_reallowed,
	recorded: m.audit_sentence_recorded,
	reordered: m.audit_sentence_reordered,
	refresh_reissued: m.audit_sentence_refresh_reissued,
	refresh_refused: m.audit_sentence_refresh_refused,
	rejected: m.audit_sentence_rejected,
	requested: m.audit_sentence_requested,
	response_time_set: m.audit_sentence_response_time_set,
	review_set: m.audit_sentence_review_set,
	retired: m.audit_sentence_retired,
	retracted: m.audit_sentence_retracted,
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
	sign_in_requested: m.audit_sentence_sign_in_requested,
	signed_in: m.audit_sentence_signed_in,
	signed_out: m.audit_sentence_signed_out,
	submitted: m.audit_sentence_submitted,
	succeeded: m.audit_sentence_succeeded,
	token_issued: m.audit_sentence_token_issued,
	token_refreshed: m.audit_sentence_token_refreshed,
	token_revoked: m.audit_sentence_token_revoked,
	topics_changed: m.audit_sentence_topics_changed,
	unpublished: m.audit_sentence_unpublished,
	unsubscribed: m.audit_sentence_unsubscribed,
	updated: m.audit_sentence_updated,
	uploaded: m.audit_sentence_uploaded
} as const satisfies Record<AuditVerb, VerbTemplate>;

/**
 * Every message function takes an optional `{ locale }`, and these maps thread
 * it rather than dropping it. The page never passes one — `getLocale()` under
 * `hooks.server.ts`'s AsyncLocalStorage is the right answer there — but the
 * unit suite runs outside that storage, where the base locale is `de`, and a
 * test that asserted German would be asserting the environment rather than the
 * sentence.
 */
export type MessageLocale = { locale?: 'de' | 'en' };
type VerbTemplate = (p: { actor: string; subject: string }, options?: MessageLocale) => string;

interface SubjectNoun {
	named: (p: { name: string }, options?: MessageLocale) => string;
	bare: (inputs?: Record<string, never>, options?: MessageLocale) => string;
}

/**
 * Both forms for every kind. A kind named today stops being named the moment
 * its row is deleted, and the bare form is what the ledger falls back to.
 *
 * Every German object is accusative, because every verb template above takes
 * one — `hat das Dokument X aktualisiert`, `hat einen Unterauftragsverarbeiter
 * gelöscht`. Keeping one case across the whole map is what lets a single
 * template per verb work at all.
 */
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
	api_token: { named: m.audit_subject_api_token_named, bare: m.audit_subject_api_token },
	oauth_grant: {
		named: m.audit_subject_oauth_grant_named,
		bare: m.audit_subject_oauth_grant
	},
	service_principal: {
		named: m.audit_subject_service_principal_named,
		bare: m.audit_subject_service_principal
	},
	scim_secret: { named: m.audit_subject_scim_secret_named, bare: m.audit_subject_scim_secret },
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
	fact: { named: m.audit_subject_fact_named, bare: m.audit_subject_fact },
	label: { named: m.audit_subject_label_named, bare: m.audit_subject_label },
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

/**
 * A trailing clause and the one `meta` key it reads.
 *
 * The key is declared here rather than buried in the render function so the
 * action map's test can check it against `META_KEYS[action]`. `applyMetaFreeze`
 * drops an undeclared key at the write, so a clause naming one would render a
 * blank with nothing anywhere to notice — a silent hole in a compliance record.
 *
 * A5 draws two clauses this map cannot have: `— contract ended` on a revoke and
 * `— consumer mailbox` on a deny. Both are free-text reasons no call site
 * records, and recording them means widening `meta`. §9.4 says so rather than
 * leaving the gap to be rediscovered.
 */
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
			// Language names in the reader's language, never the stored codes.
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
	version: {
		metaKey: 'version',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_version({ version: String(value) }, options)
	},
	// The same key, an agreement's: German says "Fassung" for an agreement and
	// keeps "Version" for document files (the copy glossary).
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

/**
 * `meta` is jsonb read back through `db.execute`'s missing type parsers in some
 * callers and through the builder's in others, so a count can arrive as a
 * number or as a string. Neither is wrong; rendering `NaN` into a ledger is.
 */
/** One narrowing for the whole module: anything that is not a plain object has
 *  no keys to read, and an empty object reads the same as a null column. */
function metaOf(meta: unknown): Record<string, unknown> {
	return typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : {};
}

/**
 * The reason codes the system writes, as a sentence **and** the code: the code
 * is the permanent value an auditor finds in the export, the sentence spares
 * them the lookup (the failure-reason pattern, `failure-reasons.ts`). Free text
 * an operator typed reads as typed.
 */
const REASON: Record<string, (inputs?: Record<string, never>, o?: MessageLocale) => string> = {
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
	// The token endpoint's refusals (`REFUSAL_REASONS` in oauth/tokens.ts).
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
	sign_in_lapsed: m.audit_reason_sign_in_lapsed,
	// drizzle/0056: the statements past the home page's sixth place.
	home_page_limit: m.audit_reason_home_page_limit
};

function reasonClause(reason: string, options?: MessageLocale): string {
	const explain = REASON[reason];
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

/** `locales` and `tiers` are arrays; anything else stringifies as itself. */
function listOf(value: unknown): string {
	return Array.isArray(value) ? value.join(', ') : String(value);
}

/**
 * Where a subject's name comes from. The four sources are not alternatives a
 * caller picks between — each action has exactly one, decided by what spec §10
 * permits the event to hold.
 */
export type NameSource =
	/**
	 * `meta[key]`, frozen at write time, else `meta[fallback]`: the content
	 * types record their `name` since 12 Dec 2026 and their `slug` before, and
	 * the log is append-only, so an older event reads by the slug it carries.
	 */
	| { readonly from: 'meta'; readonly key: string; readonly fallback?: string }
	/** `subject_id` is already the name: a company domain, a settings key. */
	| { readonly from: 'id' }
	/** Resolved server-side, because §10 forbids the event to carry it. */
	| { readonly from: 'lookup' }
	/** There is no name and there never was — the noun alone. */
	| { readonly from: 'none' };

export interface SubjectSpec {
	/**
	 * The noun this reads as, and — where `name` is a lookup — which table the
	 * resolver probes. **Not always the row's `subject_type`**: `nda_record.
	 * downloaded`'s subject is an acceptance, but its `meta` names the template,
	 * so it reads as an agreement. The column says what was touched; this says
	 * what an auditor is looking at.
	 */
	readonly kind: SubjectKind;
	readonly name: NameSource;
	readonly detail?: DetailKey;
}

/**
 * The kinds `resolveAuditNames` can actually probe. A spec asking for a lookup
 * of anything else resolves to nothing and degrades silently to the bare noun,
 * which reads as a design choice rather than as a bug — so the unit test
 * refuses it.
 */
export const LOOKUP_KINDS: ReadonlySet<SubjectKind> = new Set([
	'access_grant',
	'access_request',
	'api_token',
	'document',
	'document_file',
	'service_principal'
]);

const meta = (key: string, fallback?: string) =>
	({ from: 'meta', key, ...(fallback && { fallback }) }) as const;
/** A content item: its name as it read on the day, or its slug on an event from before names. */
const named = meta('name', 'slug');
/** An action that never carried the slug: the name, or the noun alone on an older event. */
const nameOnly = meta('name');
const id = { from: 'id' } as const;
const lookup = { from: 'lookup' } as const;
const none = { from: 'none' } as const;

/**
 * Every declared action and what its subject reads as. Grouped and commented to
 * match `META_KEYS`, so the two files can be read side by side — the freeze says
 * what a row may carry, this says what the ledger makes of it.
 *
 * `tests/unit/audit-subject.test.ts` holds four lines here that the type system
 * cannot: that this map and `META_KEYS` name the same 91 actions in both
 * directions, that no `meta` source or detail clause reads a key its action does
 * not publish, and that no lookup asks for a kind the resolver cannot probe.
 */
export const AUDIT_SUBJECT: Record<string, SubjectSpec> = {
	// --- Access requests -----------------------------------------------------
	// Every one a lookup. The name is a requester's address, which §10 confines
	// to ip/ua/actor_id — it is not in the event and cannot be put there. This
	// group is the constraint the whole module was built around.
	'access_request.submitted': { kind: 'access_request', name: lookup, detail: 'documentCount' },
	'access_request.pending': { kind: 'access_request', name: lookup },
	'access_request.approved': { kind: 'access_request', name: lookup, detail: 'tiers' },
	'access_request.denied': { kind: 'access_request', name: lookup, detail: 'tiers' },
	'access_request.info_requested': { kind: 'access_request', name: lookup },

	// --- Grants, requesters, erasure ----------------------------------------
	// The four `requester.*` verbs take no subject slot at all — their subject
	// *is* their actor, and naming the same person twice in one sentence is
	// noise. `none` rather than `lookup` so they cost no probe either.
	//
	// `requester.purged` is `none` for a sharper reason: its subject is the
	// person who was just erased, so a lookup would resolve to `erased
	// requester` and the row would read "l.reiter erased erased requester".
	'access_grant.invited': { kind: 'access_grant', name: lookup, detail: 'termDays' },
	'access_grant.revoked': { kind: 'access_grant', name: lookup },
	'access_grant.activated': { kind: 'access_grant', name: lookup, detail: 'termDays' },
	'requester.sign_in_requested': { kind: 'requester', name: none },
	'requester.signed_in': { kind: 'requester', name: none },
	'requester.signed_out': { kind: 'requester', name: none },
	'requester.purged': { kind: 'requester', name: none, detail: 'eventsPseudonymized' },

	// --- Access rules --------------------------------------------------------
	// `pattern` is in the event, frozen. A rule is editable and deletable, so the
	// pattern as it read on the day is the honest one — the same argument
	// `access/attribution.ts` makes about which rule decided a request.
	'access_rule.created': { kind: 'access_rule', name: meta('pattern') },
	'access_rule.updated': { kind: 'access_rule', name: meta('pattern') },
	'access_rule.deleted': { kind: 'access_rule', name: meta('pattern') },

	// --- Labels and CRM facts ------------------------------------------------
	// A deleted label's row is gone and its event declares no keys, so `a label`
	// is the whole honest sentence. The facts carry the domain they are about in
	// `pattern`, which is the clause, not the name.
	'label.created': { kind: 'label', name: meta('key') },
	'label.updated': { kind: 'label', name: meta('name') },
	'label.deleted': { kind: 'label', name: none },
	'api.fact.asserted': { kind: 'label', name: meta('label'), detail: 'pattern' },
	'api.fact.retracted': { kind: 'label', name: meta('label'), detail: 'pattern' },
	// Its own kind, because this action deletes every fact on a pattern and not
	// the label: `subject_id` is the label's id (so a label's history stays under
	// one subject shape, which is what `queryEvents` filters on), but rendering it
	// as `deleted a label` would assert something that did not happen.
	'api.fact.deleted': { kind: 'fact', name: meta('pattern') },

	// --- Inbound API tokens --------------------------------------------------
	// `revoked` declares nothing, but a revoked token keeps its row — unlike a
	// deleted label — so this one is a lookup rather than a bare noun.
	'api_token.created': { kind: 'api_token', name: meta('name') },
	'api_token.revoked': { kind: 'api_token', name: lookup },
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
	// The lifecycle of a service principal: the subject is the principal, named
	// by the `name` the event froze when it carries one and by a lookup when it
	// does not (`service_principal` is never deleted, so the lookup always finds it).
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
	// The row has no name: the noun alone says which secret there is to speak of.
	'scim_secret.created': { kind: 'scim_secret', name: none },
	'scim_secret.revoked': { kind: 'scim_secret', name: none },
	'mcp.call_refused': { kind: 'oauth_grant', name: meta('clientHost') },
	// A grant's refusal names the connection; a service principal's carries no
	// `clientHost`, reads through `SERVICE_ACTION_SENTENCE`, and names the scope
	// it lacked when the operation has one (a grant's meta has no `scope`).
	'api_v2.call_refused': { kind: 'oauth_grant', name: meta('clientHost'), detail: 'scope' },
	'pending_action.confirmed': { kind: 'pending_action', name: meta('operation') },
	'pending_action.failed': { kind: 'pending_action', name: meta('operation') },
	'pending_action.rejected': { kind: 'pending_action', name: meta('operation') },

	// --- Access groups -------------------------------------------------------
	'access_group.created': { kind: 'access_group', name: meta('slug') },
	'access_group.updated': { kind: 'access_group', name: meta('slug') },
	'access_group.translation.updated': { kind: 'access_group', name: none, detail: 'locales' },
	'access_group.deleted': { kind: 'access_group', name: meta('slug'), detail: 'documentCount' },
	'access_group.reordered': { kind: 'access_group', name: none },
	'access_group.members.updated': { kind: 'access_group', name: meta('slug') },

	// --- Documents -----------------------------------------------------------
	// The one content family worth a probe: `document.downloaded` and
	// `document_file.*` are the rows §9.4's `info` tone exists for — "who
	// exported what" — and their `meta` carries a uuid rather than a name.
	// `document.deleted` reads the title its event recorded, because the row is
	// gone (nothing, on an event from before titles); every other document
	// action resolves, including a file's, through `meta.documentId`.
	'document.created': { kind: 'document', name: named },
	'document.updated': { kind: 'document', name: named },
	'document.translation.updated': { kind: 'document', name: lookup, detail: 'locales' },
	'document.published': { kind: 'document', name: lookup },
	'document.archived': { kind: 'document', name: lookup },
	'document.unpublished': { kind: 'document', name: lookup },
	'document.deleted': { kind: 'document', name: nameOnly },
	'document.downloaded': { kind: 'document_file', name: lookup, detail: 'version' },
	'document_file.uploaded': { kind: 'document_file', name: lookup, detail: 'filename' },
	'document_file.deleted': { kind: 'document_file', name: lookup },
	'document.reordered': { kind: 'document_category', name: nameOnly },
	'document.pinned': { kind: 'document', name: named },
	'document.unpinned': { kind: 'document', name: named },
	// About the home page's list, not one document.
	'document.pins_set': { kind: 'document', name: none },
	// The storage sweep: no row named the objects, so there is nothing to name.
	'stored_object.deleted': { kind: 'stored_object', name: none, detail: 'objectCount' },
	'document_category.created': { kind: 'document_category', name: named },
	'document_category.updated': { kind: 'document_category', name: nameOnly },
	'document_category.deleted': { kind: 'document_category', name: nameOnly },
	'document_category.reordered': { kind: 'document_category', name: none },

	// --- FAQ answers ---------------------------------------------------------
	'answer_category.created': { kind: 'answer_category', name: named },
	'answer_category.updated': { kind: 'answer_category', name: nameOnly },
	'answer_category.deleted': { kind: 'answer_category', name: nameOnly },
	'answer_category.reordered': { kind: 'answer_category', name: none },
	'answer.created': { kind: 'answer', name: named },
	'answer.updated': { kind: 'answer', name: named },
	'answer.published': { kind: 'answer', name: named },
	'answer.reviewed': { kind: 'answer', name: nameOnly },
	'answer.auto_send_approved': { kind: 'answer', name: nameOnly },
	'answer.auto_send_revoked': { kind: 'answer', name: nameOnly },
	'answer.variant_added': { kind: 'answer', name: nameOnly },
	'answer.variant_deleted': { kind: 'answer', name: nameOnly },
	'answer.references_set': { kind: 'answer', name: nameOnly },
	'answer.framework_refs_set': { kind: 'answer', name: nameOnly },
	'answer.translation.updated': { kind: 'answer', name: nameOnly, detail: 'locales' },
	'answer.deleted': { kind: 'answer', name: nameOnly },
	'answer.reordered': { kind: 'answer_category', name: nameOnly },

	// --- Certifications ------------------------------------------------------
	'certification.created': { kind: 'certification', name: named },
	'certification.updated': { kind: 'certification', name: named },
	'certification.published': { kind: 'certification', name: named },
	'certification.translation.updated': { kind: 'certification', name: nameOnly, detail: 'locales' },
	'certification.deleted': { kind: 'certification', name: nameOnly },
	'certification.reordered': { kind: 'certification', name: none },

	// --- Controls ------------------------------------------------------------
	'control.created': { kind: 'control', name: named },
	'control.updated': { kind: 'control', name: named },
	'control.published': { kind: 'control', name: named },
	'control.translation.updated': { kind: 'control', name: nameOnly, detail: 'locales' },
	'control.deleted': { kind: 'control', name: nameOnly },
	'control_group.created': { kind: 'control_group', name: named },
	'control_group.updated': { kind: 'control_group', name: nameOnly },
	// A control action about the group: the order is the group's list, not any one control.
	'control.reordered': { kind: 'control_group', name: nameOnly },
	'control_group.deleted': { kind: 'control_group', name: nameOnly },
	'control_group.reordered': { kind: 'control_group', name: none },

	// --- Posture statements --------------------------------------------------
	'posture.created': { kind: 'posture_statement', name: named },
	'posture.updated': { kind: 'posture_statement', name: named, detail: 'reason' },
	'posture.published': { kind: 'posture_statement', name: named },
	'posture.translation.updated': { kind: 'posture_statement', name: nameOnly, detail: 'locales' },
	'posture.deleted': { kind: 'posture_statement', name: nameOnly },
	'posture.reordered': { kind: 'posture_statement', name: none },

	// --- Subprocessors -------------------------------------------------------
	'subprocessor.created': { kind: 'subprocessor', name: named },
	'subprocessor.updated': { kind: 'subprocessor', name: named },
	'subprocessor.published': { kind: 'subprocessor', name: named },
	'subprocessor.translation.updated': { kind: 'subprocessor', name: nameOnly, detail: 'locales' },
	'subprocessor.deleted': { kind: 'subprocessor', name: nameOnly },
	'subprocessor.reordered': { kind: 'subprocessor', name: none },
	'subprocessor.logo_set': { kind: 'subprocessor', name: nameOnly },
	'subprocessor.logo_removed': { kind: 'subprocessor', name: nameOnly },

	// --- Update posts --------------------------------------------------------
	// The action reads `update.*` while the subject type is `update_post`; the
	// noun follows the subject, as it does everywhere else.
	'update.created': { kind: 'update_post', name: named },
	'update.updated': { kind: 'update_post', name: named },
	'update.published': { kind: 'update_post', name: named },
	'update.translation.updated': { kind: 'update_post', name: nameOnly, detail: 'locales' },
	'update.deleted': { kind: 'update_post', name: nameOnly },

	// --- NDA templates -------------------------------------------------------
	// `nda_record.downloaded` is the one row whose noun deliberately parts from
	// its `subject_type`: the subject is an acceptance, but `meta` names the
	// template and the version, and "downloaded agreement mutual-nda — version 4"
	// is what an auditor is looking at.
	//
	// `nda_acceptance.recorded` is `none` because its actor is the person who
	// signed: "l.kaya@trumpf.example recorded a signature" says it once.
	'nda_template.created': { kind: 'nda_template', name: named },
	'nda_template.updated': { kind: 'nda_template', name: named },
	'nda_template.translation.updated': { kind: 'nda_template', name: nameOnly, detail: 'locales' },
	'nda_template_version.created': { kind: 'nda_template_version', name: meta('version') },
	'nda_template_version.updated': {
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

	// --- Reports and exports -------------------------------------------------
	// `access_report.generated`'s subject id *is* the company domain, so it reads
	// without a probe and without a meta key. The two CSV exports have no subject
	// at all — the noun is the export and the clause is how much left the box,
	// which is the whole question those rows exist to answer.
	'access_report.generated': { kind: 'company', name: id },
	'audit_export.generated': { kind: 'audit_export', name: none, detail: 'rowCount' },
	'request_export.generated': { kind: 'request_export', name: none, detail: 'rowCount' },

	// --- Settings ------------------------------------------------------------
	// `subject_id` is the settings key — `access`, `branding` — so `id` again.
	'settings.access.updated': { kind: 'setting', name: id },
	'settings.access.response_time_set': { kind: 'setting', name: id },
	'settings.access.personal_email_notice_set': { kind: 'setting', name: id },
	'settings.agents.review_set': { kind: 'setting', name: id },
	'settings.branding.updated': { kind: 'setting', name: id, detail: 'changed' },

	// --- Event endpoints (egress) -------------------------------------------
	// `name` is the operator's label for the endpoint. The URL is deliberately
	// not in `meta` and is deliberately not here: it carries a shared secret in
	// its query string.
	'event_endpoint.created': { kind: 'event_endpoint', name: meta('name') },
	'event_endpoint.updated': { kind: 'event_endpoint', name: meta('name') },
	'event_endpoint.deleted': { kind: 'event_endpoint', name: meta('name') },
	'event_endpoint.disabled': { kind: 'event_endpoint', name: meta('name'), detail: 'reason' },

	// --- Subscriptions -------------------------------------------------------
	// Never named, and that is a decision rather than an omission: a subscriber's
	// address is personal data that `purgeRequester` does not reach, so it must
	// not be rendered into a ledger that can never be corrected. The topic count
	// is company data and is what these rows have to say.
	'subscription.requested': { kind: 'subscription', name: none, detail: 'topicCount' },
	'subscription.confirmed': { kind: 'subscription', name: none },
	'subscription.topics_changed': { kind: 'subscription', name: none, detail: 'topicCount' },
	'subscription.unsubscribed': { kind: 'subscription', name: none },

	// --- Staff authentication ------------------------------------------------
	// All four take their actor as their subject, so none renders a subject name.
	// A refused login has no `staff_user` row to point at at all — the IdP claims
	// are in `meta` and withheld from every consumer (`WITHHELD_META_KEYS`), so
	// `reason` is the clause and the identity stays where it was put.
	'staff.login_failed': { kind: 'staff', name: none, detail: 'reason' },
	'staff.login.denied': { kind: 'staff', name: none, detail: 'reason' },
	'staff.login.succeeded': { kind: 'staff', name: none, detail: 'role' },
	'staff.logout': { kind: 'staff', name: none },

	// --- Staff deprovisioning (SCIM) -----------------------------------------
	// `none` because staff is not a lookup kind and `meta` carries no name; the
	// actor is the SCIM token, and `reason` names the operation.
	'staff.disabled': { kind: 'staff', name: none, detail: 'reason' },
	'staff.enabled': { kind: 'staff', name: none, detail: 'reason' }
};

/**
 * Templates keyed on the whole action rather than on its verb, consulted first.
 *
 * The escape hatch a 91-action vocabulary needs, and it currently holds one
 * entry. `staff.login.denied` shares the verb `denied` with
 * `access_request.denied`, but the two read in opposite directions: a staff
 * decision denies a *request*, whereas a refused login denies the actor
 * themselves, so `{actor} denied {subject}` comes out backwards. Every one of
 * that action's call sites means the same sentence — an account that is
 * disabled, one whose IdP groups do not authorise it, and one its SCIM record
 * refuses — and none has a subject the verb could take.
 */
const AUDIT_ACTION_SENTENCE: Record<string, VerbTemplate> = {
	'staff.login.denied': m.audit_sentence_action_staff_login_denied,
	// The grant subject names the grant ("die Freigabe für …"), which is what
	// "revoked" takes; an invitation creates one, and "invited" would take a
	// person, so it reads as the grant being set up by invitation.
	'access_grant.invited': m.audit_sentence_action_access_grant_invited,
	// Written with the `system` actor, because nobody is signed in when a visitor
	// submits the form; "the system submitted" would name the wrong party.
	'access_request.submitted': m.audit_sentence_action_access_request_submitted,
	// The actor is the person who agreed. They recorded nothing; they accepted.
	'nda_acceptance.recorded': m.audit_sentence_action_nda_acceptance_recorded,
	// The subject is the group, but what moved is its controls: "reordered the
	// control group" would read as the group moving among groups.
	'control.reordered': m.audit_sentence_action_control_reordered,
	// The same for a category's FAQ answers.
	'answer.reordered': m.audit_sentence_action_answer_reordered,
	// About the list, not one certification: "reordered a certification" would
	// say one moved.
	'certification.reordered': m.audit_sentence_action_certification_reordered,
	// The same for the list of subprocessors.
	'subprocessor.reordered': m.audit_sentence_action_subprocessor_reordered,
	// About the home page's list: what it shows and in which order.
	'posture.reordered': m.audit_sentence_action_posture_reordered,
	// The subject is the category, but what moved is its documents.
	'document.reordered': m.audit_sentence_action_document_reordered,
	// About the lists themselves: the categories or groups moved among each other.
	'control_group.reordered': m.audit_sentence_action_control_group_reordered,
	'document_category.reordered': m.audit_sentence_action_document_category_reordered,
	'answer_category.reordered': m.audit_sentence_action_answer_category_reordered,
	'access_group.reordered': m.audit_sentence_action_access_group_reordered,
	// What changed is which documents it holds, not the group itself.
	'access_group.members.updated': m.audit_sentence_action_access_group_members_updated
};

/**
 * Events an agent makes with what its connection gives it, said as the
 * agent's own: the actor already names the connection, so the subject the
 * shared template would add ("the agent connection to …") says it twice.
 * Only for an actor with an agent; the same action by the person in person
 * (a revocation on the Agents page) takes the shared template.
 */
const AGENT_ACTION_SENTENCE: Record<string, VerbTemplate> = {
	'oauth_grant.code_exchanged': m.audit_sentence_agent_code_exchanged,
	'oauth_grant.token_refreshed': m.audit_sentence_agent_token_refreshed,
	'oauth_grant.assertion_exchanged': m.audit_sentence_agent_assertion_exchanged,
	'oauth_grant.revoked': m.audit_sentence_agent_revoked,
	'mcp.call_refused': m.audit_sentence_agent_call_refused,
	'api_v2.call_refused': m.audit_sentence_agent_call_refused
};

/**
 * Events a service principal makes on its own behalf. The actor already names
 * the API client, and it has no agent connection for the shared template's
 * subject to name ("refused a call through an agent connection" was false).
 */
const SERVICE_ACTION_SENTENCE: Record<string, VerbTemplate> = {
	'api_v2.call_refused': m.audit_sentence_service_call_refused
};

/**
 * A request an access rule decided at verification. `verify.ts` writes these
 * with the requester as actor, because the requester's click is what ran the
 * rule — so the shared template would read "anna@… approved the request from
 * anna@…". A staff decision has a `staff` actor and never lands here.
 */
const RULE_DECISION_SENTENCE: Record<string, VerbTemplate> = {
	'access_request.approved': m.audit_sentence_rule_approved,
	'access_request.denied': m.audit_sentence_rule_denied
};

/** The settings pages' own names, for the `setting` subject's key. */
const SETTING_NAME: Record<string, (inputs?: Record<string, never>, o?: MessageLocale) => string> =
	{
		access: m.admin_access_settings,
		branding: m.admin_branding
	};

/**
 * What an erased person's subject reads as, per kind. A request or a grant is
 * still a request or a grant when the person behind it is gone; only the
 * requester itself is the person ("l.reiter nahm eine gelöschte Person an"
 * was the sentence a single erased noun produced).
 */
const ERASED_SUBJECT: Partial<Record<SubjectKind, SubjectNoun['bare']>> = {
	access_request: m.audit_subject_access_request_erased,
	access_grant: m.audit_subject_access_grant_erased
};

/** One resolved name. `erased` is the branch A5 does not draw. */
export interface AuditName {
	readonly label: string | null;
	readonly erased: boolean;
}

/**
 * Every name a page of rows needs, keyed `<kind>:<id>`. A plain object rather
 * than a `Map` because it crosses the load boundary as JSON.
 */
export type AuditNames = Record<string, AuditName>;

/** The columns a sentence reads. Structurally satisfied by an `AuditEventRow`
 *  and by the page's serialised row alike, so neither side needs a conversion. */
export interface SentenceRow {
	readonly action: string;
	readonly actorType: string;
	readonly actorId: string | null;
	readonly subjectType: string | null;
	readonly subjectId: string | null;
	/** The agent's host when the person acted through one (`AuditActor`'s `via`). */
	readonly actorClientHost?: string | null;
	/**
	 * `unknown`, not `Record<string, unknown>`. `meta` is jsonb: drizzle types it
	 * as `{}` on the server and it crosses the load boundary as `unknown`, and
	 * `META_KEYS` freezes the column's *keys* rather than giving it a type. So the
	 * narrowing happens here, once, instead of at every call site with a cast.
	 */
	readonly meta: unknown;
}

/** `AuditActor['type']` spelled for a message key — the union has two hyphens
 *  and message keys do not. Anything unrecognised reads as the system, which is
 *  the actor a row with no better answer was written by. */
const ACTOR_NOUN: Record<string, (inputs?: Record<string, never>, o?: MessageLocale) => string> = {
	staff: m.audit_actor_staff,
	'staff-unresolved': m.audit_actor_staff_unresolved,
	requester: m.audit_actor_requester,
	subscriber: m.audit_actor_subscriber,
	system: m.audit_actor_system,
	'api-token': m.audit_actor_api_token,
	service: m.audit_actor_service,
	scim: m.audit_actor_scim
};

/** Which name table an actor type resolves through. `staff-unresolved` has a
 *  null id by construction, `system` never has one, and `subscriber` is
 *  deliberately never named — a subscriber's address is personal data
 *  `purgeRequester` does not reach, so it must not enter a ledger that cannot
 *  be corrected. Exported so the probes gather ids by the same map the
 *  sentence reads names by. */
export const ACTOR_LOOKUP: Record<
	string,
	'staff' | 'requester' | 'api_token' | 'service_principal'
> = {
	staff: 'staff',
	requester: 'requester',
	'api-token': 'api_token',
	service: 'service_principal'
};

/**
 * The actor's identity — the one thing the ACTOR column no longer carries.
 *
 * Phase 6 took the uuid out of that cell (A5-4) because it was half of what kept
 * these rows off §9.4's 32px, and A5's design is that the *name* reappears here.
 *
 * Falls back to the type word, which is also what an erased actor reads as:
 * `purgeRequester` nulls `actor_id`, so there is no id left to resolve — and an
 * anonymous public download writes `{type: 'requester', id: null}` too. The two
 * are indistinguishable by construction, and the sentence does not pretend
 * otherwise (§9.4).
 */
function actorName(row: SentenceRow, names: AuditNames, options?: MessageLocale): string {
	const table = ACTOR_LOOKUP[row.actorType];
	const resolved = table && row.actorId ? names[`${table}:${row.actorId}`] : undefined;
	if (resolved?.label) return resolved.label;

	return (ACTOR_NOUN[row.actorType] ?? m.audit_actor_system)(undefined, options);
}

/** The subject phrase: the noun, named when the event or a lookup can name it,
 *  bare when neither can. */
function subjectPhrase(
	spec: SubjectSpec,
	row: SentenceRow,
	names: AuditNames,
	options?: MessageLocale
): string {
	const noun = SUBJECT_NOUN[spec.kind];

	if (spec.name.from === 'lookup') {
		const resolved = names[`${spec.kind}:${row.subjectId}`];
		// Checked before the label, because a purged requester has both: a row that
		// still resolves and an address that must never be rendered.
		if (resolved?.erased) {
			return (ERASED_SUBJECT[spec.kind] ?? m.audit_subject_erased)(undefined, options);
		}
		if (resolved?.label) return noun.named({ name: resolved.label }, options);
		return noun.bare(undefined, options);
	}

	if (spec.name.from === 'meta') {
		const recorded = metaOf(row.meta);
		const value =
			recorded[spec.name.key] ?? (spec.name.fallback ? recorded[spec.name.fallback] : undefined);
		return value === undefined || value === null
			? noun.bare(undefined, options)
			: noun.named({ name: String(value) }, options);
	}

	if (spec.name.from === 'id' && row.subjectId) {
		const word = spec.kind === 'setting' ? SETTING_NAME[row.subjectId] : undefined;
		return noun.named({ name: word ? word(undefined, options) : row.subjectId }, options);
	}

	return noun.bare(undefined, options);
}

/** The trailing clause, or null when the declared key is absent — a declared key
 *  may still be missing or null, and a dangling em dash is worse than no
 *  clause. */
function detailClause(key: DetailKey, meta: unknown, options?: MessageLocale): string | null {
	const value = metaOf(meta)[DETAIL[key].metaKey];
	if (value === undefined || value === null) return null;
	// A request by tier or group names no documents; "— 0 documents" would
	// read as an empty request.
	if (key === 'documentCount' && countOf(value) === 0) return null;

	return DETAIL[key].render(value, options);
}

/**
 * A5's subject cell, as a sentence.
 *
 * Total by construction: an action this map has never seen renders its name
 * beside the actor rather than throwing, for the reason `auditTone`'s neutral
 * fallback exists — `audit_event` is append-only and never pruned, so it holds
 * rows written by every version that ever ran, including actions a later
 * release stopped declaring. The ledger renders them.
 *
 * `options` exists for the unit suite, which runs outside `hooks.server.ts`'s
 * locale storage. The page passes nothing and gets `getLocale()`.
 */
export function auditSubjectSentence(
	row: SentenceRow,
	names: AuditNames,
	options?: MessageLocale
): string {
	// A person acting through an agent is not the person in person: the
	// sentence names the agent, as the actor column does (operations spec
	// §Audit attribution).
	const agentHost = row.actorType === 'staff' ? row.actorClientHost : null;
	const person = actorName(row, names, options);
	const actor = agentHost ? m.audit_actor_agent_of({ person, host: agentHost }, options) : person;
	const spec = AUDIT_SUBJECT[row.action];
	const verb = row.action.slice(row.action.lastIndexOf('.') + 1);
	const template =
		(agentHost ? AGENT_ACTION_SENTENCE[row.action] : undefined) ??
		(row.actorType === 'service' ? SERVICE_ACTION_SENTENCE[row.action] : undefined) ??
		(row.actorType === 'requester' ? RULE_DECISION_SENTENCE[row.action] : undefined) ??
		AUDIT_ACTION_SENTENCE[row.action] ??
		AUDIT_VERB_SENTENCE[verb as AuditVerb];

	if (!spec || !template) return m.audit_sentence_unknown({ actor, action: row.action }, options);

	const sentence = template({ actor, subject: subjectPhrase(spec, row, names, options) }, options);
	const detail = spec.detail ? detailClause(spec.detail, row.meta, options) : null;

	return detail ? `${sentence} — ${detail}` : sentence;
}
