import { describe, expect, it } from 'vitest';
import { catalog } from '../helpers/messages';

const DE_FORBIDDEN = [
	'Senke',
	'Stapel',
	'Attestierung',
	'attestiert',
	'Zugriffsregel',
	'Zugriffsstufe',
	'Zugriffsrecht',
	'Antragsteller',
	'Besucher',
	'Mitarbeitende',
	'Magic Link',
	'Fakt',
	'Löschersuchen',
	'Object Lock',
	'Digest',
	'Sequenz',
	'Label'
];

const EN_FORBIDDEN = [
	/\bbatch(es)?\b/i,
	/\bsequence\b/i,
	/\bdigests?\b/i,
	/\bsinks?\b/i,
	/\bdeployment\b/i
];
const ENV_VAR = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

const ENV_VAR_ALLOWED = new Set([
	'admin_api_clients_api_off',
	'admin_scim_off_sentence',
	'admin_idp_hint',
	'admin_egress_reason_egress_disabled',
	'admin_egress_reason_signing_key_missing',
	'admin_integrations_egress_off',
	'admin_integrations_error_format',
	'admin_integrations_secret_missing',
	'admin_auditsink_off',
	'admin_overview_item_mail_off',
	'admin_invite_intro_mail_off',
	'admin_decision_deny_hint_mail_off',
	'admin_decision_request_info_mail_off'
]);

/** Strings with legal weight, held by a snapshot: a change to one needs legal's review. */
const LEGAL_PREFIXES = ['record_', 'download_confidentiality_notice', 'agreement_erasure_notice'];

const en = catalog('en');
const de = catalog('de');

function offences(
	messages: Record<string, unknown>,
	matches: (text: string, key: string) => string | null
): string[] {
	return Object.entries(messages).flatMap(([key, value]) => {
		const term = matches(JSON.stringify(value), key);

		return term ? [`${key}: ${term}`] : [];
	});
}

describe('the copy glossary', () => {
	it('keeps German to the glossary', () => {
		expect(
			offences(de, (text) => {
				// A substring, not a word: German builds these into compounds.
				return DE_FORBIDDEN.find((word) => text.includes(word)) ?? null;
			})
		).toEqual([]);
	});

	it('keeps the machinery out of English', () => {
		expect(
			offences(en, (text, key) => {
				for (const pattern of EN_FORBIDDEN) {
					const found = text.match(pattern)?.[0];
					if (found) return found;
				}
				if (key.endsWith('_hint') || ENV_VAR_ALLOWED.has(key)) return null;

				return text.match(ENV_VAR)?.[0] ?? null;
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
});
