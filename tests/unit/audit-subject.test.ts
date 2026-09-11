import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE } from '../../src/lib/admin/audit-tone';
import {
	AUDIT_VERB_SENTENCE,
	DETAIL,
	SUBJECT_KINDS,
	SUBJECT_NOUN
} from '../../src/lib/admin/audit-subject';

const EN = { locale: 'en' } as const;
const DE = { locale: 'de' } as const;

describe('the audit sentence vocabulary', () => {
	it('has a sentence template for every verb the tone map knows', () => {
		// The verb list is already exhaustive against META_KEYS — `audit-tone.test.ts`
		// is what holds that line. This asserts the second map agrees with the first,
		// so a verb added there and forgotten here is a failure rather than a blank.
		const missing = Object.keys(AUDIT_VERB_TONE).filter((verb) => !(verb in AUDIT_VERB_SENTENCE));

		expect(missing).toEqual([]);
	});

	it('has both a named and a bare form for every subject kind', () => {
		// Both forms, always. A kind that is named today can stop being named
		// tomorrow — a content row is deleted and its lookup returns nothing — and
		// the bare form is what the ledger falls back to. An absent one renders
		// `undefined` into a compliance record.
		for (const kind of SUBJECT_KINDS) {
			expect(typeof SUBJECT_NOUN[kind].named, kind).toBe('function');
			expect(typeof SUBJECT_NOUN[kind].bare, kind).toBe('function');
		}
	});

	// The locale is pinned on every assertion below. `baseLocale` is `de` and the
	// unit suite runs outside `hooks.server.ts`'s AsyncLocalStorage, so an
	// unpinned assertion would be asserting the environment rather than the
	// sentence — and would start failing the day an operator's LOCALES changed.
	it('renders a representative sentence in English', () => {
		const subject = SUBJECT_NOUN.api_token.named({ name: 'SIEM export' }, EN);

		expect(AUDIT_VERB_SENTENCE.created({ actor: 'l.reiter', subject }, EN)).toBe(
			'l.reiter created API token “SIEM export”'
		);
	});

	it('renders the bare form when there is no name', () => {
		const subject = SUBJECT_NOUN.label.bare(undefined, EN);

		expect(AUDIT_VERB_SENTENCE.deleted({ actor: 'k.ito', subject }, EN)).toBe(
			'k.ito deleted a label'
		);
	});

	it('renders the same sentence in German with the participle at the end', () => {
		// The reason these are per-verb templates rather than one `{actor} {verb}
		// {subject}` frame: German moves the participle past the object, so word
		// order is part of the translation and no shared frame can carry it.
		const subject = SUBJECT_NOUN.label.bare(undefined, DE);

		expect(AUDIT_VERB_SENTENCE.deleted({ actor: 'k.ito', subject }, DE)).toBe(
			'k.ito hat ein Label gelöscht'
		);
	});

	it('names the meta key every detail clause reads', () => {
		// The clause and the key are declared together so the action map's test
		// below can check the key against `META_KEYS[action]`. A clause with no key
		// could not be checked at all.
		for (const [key, detail] of Object.entries(DETAIL)) {
			expect(detail.metaKey, key).toBeTruthy();
		}
	});
});
