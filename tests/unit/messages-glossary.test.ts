import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The German glossary, enforced. Each term below was once the word-for-word
 * rendering of an engineer's English ("Senke" for sink, "Stapel" for batch),
 * or the second word for a concept that already had one. The glossary itself
 * is the copy design's appendix A; this is the part of it a test can hold.
 */
const DE_FORBIDDEN = [
	'Senke',
	'Stapel',
	'Attestierung',
	'attestiert',
	'Zugriffsregel',
	'Zugriffsstufe',
	'Zugriffsrecht',
	'Antragsteller',
	'Mitarbeitende',
	'Magic Link',
	'Fakt',
	'Löschersuchen',
	'Object Lock',
	'Digest',
	'Sequenz',
	'Label'
];

/**
 * The machinery an operator never needs to read about. An environment variable
 * an operator must set is the one exception, and only in a hint.
 */
const EN_FORBIDDEN = [
	/\bbatch(es)?\b/i,
	/\bsequence\b/i,
	/\bdigests?\b/i,
	/\bsinks?\b/i,
	/\bdeployment\b/i
];
const ENV_VAR = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

/**
 * Key prefixes not yet rewritten, one group per area of the rewrite. A key is
 * exempt while any prefix here matches it; each area removes its own group as
 * it lands, and the list ends empty.
 */
export const PENDING: string[] = [
	// Requests and decisions
	'admin_request',
	'admin_requests',
	'admin_requested',
	'admin_decision',
	'admin_decided',
	'admin_deny',
	'admin_invite',
	'admin_justification',
	'admin_scope',
	'nav_requests',
	'mail_request',
	'mail_invite',
	// Grants, requesters, companies
	'admin_grant',
	'admin_grants',
	'admin_granted',
	'admin_revoke',
	'admin_expires',
	'admin_ended',
	'admin_term',
	'admin_requester',
	'admin_requesters',
	'admin_company',
	'admin_purge',
	'admin_acceptance',
	'nav_grants',
	'nav_requesters',
	'mail_grant',
	'mail_acceptance',
	// Overview, dashboard, insights, shell
	'admin_overview',
	'admin_dashboard',
	'admin_nav',
	'admin_breadcrumb',
	'admin_search',
	'admin_sign',
	'admin_error',
	'admin_cancel',
	'admin_confirm',
	'admin_save',
	'admin_saved',
	'admin_discard',
	'admin_delete',
	'admin_new',
	'admin_no',
	'admin_not',
	'admin_never',
	'admin_row',
	'admin_result',
	'admin_status',
	'admin_last',
	'admin_first',
	'admin_started',
	'nav_admin',
	'nav_overview',
	'nav_insights',
	'mail_staff',
	// Content editors
	'admin_document',
	'admin_agreement',
	'admin_certificate',
	'admin_posture',
	'admin_category',
	'admin_categories',
	'admin_file',
	'admin_upload',
	'admin_visibility',
	'admin_tier',
	'admin_publish',
	'admin_published',
	'admin_archive',
	'admin_locale',
	'admin_slug',
	'admin_title',
	'admin_body',
	'admin_description',
	'admin_summary',
	'admin_question',
	'admin_answer',
	'admin_announced',
	'admin_framework',
	'admin_issuer',
	'admin_valid',
	'admin_evidence',
	'admin_hosting',
	'admin_dpa',
	'admin_requirement',
	'admin_requirements',
	'admin_priority',
	'admin_position',
	'admin_kind',
	'admin_name',
	'admin_contact',
	'admin_legal',
	'admin_change',
	'admin_clear',
	'nav_documents',
	'nav_agreements',
	'nav_certifications',
	'nav_controls',
	'nav_posture',
	'nav_subprocessors',
	'nav_faq',
	'nav_updates',
	'mail_nda',
	'mail_sign',
	// Access rules, groups, labels, facts, tokens
	'admin_rule',
	'admin_rules',
	'admin_group',
	'admin_groups',
	'admin_label',
	'admin_labels',
	'admin_fact',
	'admin_facts',
	'admin_token',
	'admin_tokens',
	'admin_domain',
	'admin_access',
	'nav_rules',
	'nav_groups',
	'nav_labels',
	'nav_facts',
	'nav_tokens',
	// Integrations
	'admin_integrations',
	'admin_egress',
	// Audit-log archive
	'admin_auditsink',
	// Audit log
	'admin_audit',
	'audit_actor',
	'audit_detail',
	'audit_sentence',
	'audit_subject',
	'nav_audit',
	// Branding, theme, settings
	'admin_branding',
	'admin_theme',
	'admin_appearance',
	'admin_color',
	'admin_logo',
	'admin_org',
	'admin_organization',
	'admin_content',
	// Portal
	'portal_',
	'request_',
	'resume_',
	'confirm_',
	'subscribe_',
	'manage_',
	'documents_',
	'certifications_',
	'subprocessors_',
	'update_kind',
	'content_fallback',
	'access_',
	'agreement_accepted',
	'agreement_moved',
	'agreement_unavailable',
	'site_title',
	// Mail
	'mail_subscription',
	'mail_verify',
	'mail_',
	// Legal strings
	'record_',
	'download_confidentiality_notice',
	'agreement_erasure_notice'
];

/**
 * Strings with legal weight: printed into the acceptance-record PDF that is
 * stored as evidence, stamped onto every watermarked download, or a privacy
 * disclosure. They change in one deliberate commit, shown to legal, and the
 * snapshot is what keeps an earlier area from changing them in passing.
 */
export const LEGAL_PREFIXES = [
	'record_',
	'download_confidentiality_notice',
	'agreement_erasure_notice'
];

function catalog(locale: string): Record<string, unknown> {
	const parsed = JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as Record<
		string,
		unknown
	>;
	delete parsed.$schema;

	return parsed;
}

const en = catalog('en');
const de = catalog('de');
const pending = (key: string) => PENDING.some((prefix) => key.startsWith(prefix));

function offences(
	messages: Record<string, unknown>,
	matches: (text: string, key: string) => string | null
): string[] {
	return Object.entries(messages)
		.filter(([key]) => !pending(key))
		.flatMap(([key, value]) => {
			const term = matches(JSON.stringify(value), key);

			return term ? [`${key}: ${term}`] : [];
		});
}

describe('the copy glossary', () => {
	it('keeps German to the glossary', () => {
		expect(
			offences(de, (text) => {
				// A substring, not a word: German builds these into compounds and
				// inflections ("Audit-Log-Senke", "Zugriffsregeln"), every one of them wrong.
				return DE_FORBIDDEN.find((word) => text.includes(word)) ?? null;
			})
		).toEqual([]);
	});

	it('keeps the machinery out of English', () => {
		expect(
			offences(en, (text, key) => {
				const pattern = EN_FORBIDDEN.find((re) => re.test(text));
				if (pattern) return text.match(pattern)![0];
				if (!key.endsWith('_hint') && ENV_VAR.test(text)) return text.match(ENV_VAR)![0];

				return null;
			})
		).toEqual([]);
	});

	it('changes legal strings only deliberately', () => {
		const legal = Object.keys(en)
			.filter((key) => LEGAL_PREFIXES.some((prefix) => key.startsWith(prefix)))
			.sort();

		expect(
			Object.fromEntries(legal.map((key) => [key, { en: en[key], de: de[key] }]))
		).toMatchSnapshot();
	});

	it('names only prefixes that exist in the pending list', () => {
		expect(
			PENDING.filter((prefix) => !Object.keys(en).some((key) => key.startsWith(prefix)))
		).toEqual([]);
	});
});
