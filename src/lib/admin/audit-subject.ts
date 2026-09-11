/**
 * What an audit event was *about*, as a sentence — spec §9.4's SUBJECT column,
 * which A5 draws as `l.reiter revoked s.oyelaran@zollern.example` where the
 * build drew a subject type over a raw uuid.
 *
 * Here rather than in `$lib/server/**` for the same reason `audit-tone.ts` is:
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
 *   It joins for it from an id, in `$lib/server/audit/subject-names.ts`.
 *   Widening `meta` instead would put an address into a column that can never
 *   be corrected, which is the thing the audit design is built not to do.
 *
 * And a fourth non-source: **nothing**. A `label.deleted` declares no keys and
 * its row is gone, so `k.ito deleted a label` is the whole honest sentence.
 */
import { m } from '$lib/paraglide/messages.js';
import type { AuditVerb } from './audit-tone';

/**
 * The 26 kinds of thing an audit event can be about, as a closed union.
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
	'label',
	'nda_acceptance',
	'nda_template',
	'nda_template_version',
	'request_export',
	'requester',
	'setting',
	'staff',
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
	approved: m.audit_sentence_approved,
	archived: m.audit_sentence_archived,
	asserted: m.audit_sentence_asserted,
	confirmed: m.audit_sentence_confirmed,
	created: m.audit_sentence_created,
	deleted: m.audit_sentence_deleted,
	denied: m.audit_sentence_denied,
	disabled: m.audit_sentence_disabled,
	downloaded: m.audit_sentence_downloaded,
	generated: m.audit_sentence_generated,
	info_requested: m.audit_sentence_info_requested,
	invited: m.audit_sentence_invited,
	login_failed: m.audit_sentence_login_failed,
	logout: m.audit_sentence_logout,
	pending: m.audit_sentence_pending,
	published: m.audit_sentence_published,
	purged: m.audit_sentence_purged,
	recorded: m.audit_sentence_recorded,
	requested: m.audit_sentence_requested,
	retired: m.audit_sentence_retired,
	retracted: m.audit_sentence_retracted,
	revoked: m.audit_sentence_revoked,
	sign_in_requested: m.audit_sentence_sign_in_requested,
	signed_in: m.audit_sentence_signed_in,
	signed_out: m.audit_sentence_signed_out,
	submitted: m.audit_sentence_submitted,
	succeeded: m.audit_sentence_succeeded,
	topics_changed: m.audit_sentence_topics_changed,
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
	api_token: { named: m.audit_subject_api_token_named, bare: m.audit_subject_api_token },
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
	request_export: {
		named: m.audit_subject_request_export_named,
		bare: m.audit_subject_request_export
	},
	requester: { named: m.audit_subject_requester_named, bare: m.audit_subject_requester },
	setting: { named: m.audit_subject_setting_named, bare: m.audit_subject_setting },
	staff: { named: m.audit_subject_staff_named, bare: m.audit_subject_staff },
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
			m.audit_detail_locales({ locales: listOf(value) }, options)
	},
	pattern: {
		metaKey: 'pattern',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_pattern({ pattern: String(value) }, options)
	},
	reason: {
		metaKey: 'reason',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_reason({ reason: String(value) }, options)
	},
	role: {
		metaKey: 'role',
		render: (value: unknown, options?: MessageLocale) =>
			m.audit_detail_role({ role: String(value) }, options)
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
			m.audit_detail_tiers({ tiers: listOf(value) }, options)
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
function countOf(value: unknown): number {
	const count = Number(value);
	return Number.isFinite(count) ? count : 0;
}

/** `locales` and `tiers` are arrays; anything else stringifies as itself. */
function listOf(value: unknown): string {
	return Array.isArray(value) ? value.join(', ') : String(value);
}
