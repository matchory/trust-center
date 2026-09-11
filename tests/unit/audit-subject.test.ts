import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE } from '../../src/lib/admin/audit-tone';
import {
	AUDIT_SUBJECT,
	AUDIT_VERB_SENTENCE,
	DETAIL,
	LOOKUP_KINDS,
	SUBJECT_KINDS,
	SUBJECT_NOUN
} from '../../src/lib/admin/audit-subject';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';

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

describe('the audit subject map', () => {
	it('declares a subject for every action META_KEYS declares', () => {
		// The exhaustiveness that matters, and it cannot be a compile error: action
		// names are strings in a `Record<string, …>`, so a new action type-checks
		// fine and would render the unknown-action fallback forever. This names the
		// action it did not know, so the fix is one line.
		const undeclared = Object.keys(META_KEYS).filter((action) => !(action in AUDIT_SUBJECT));

		expect(undeclared).toEqual([]);
	});

	it('declares no subject for an action META_KEYS does not have', () => {
		// The other direction. An action renamed in META_KEYS leaves a dead entry
		// here that renders for nothing and reads as coverage it is not.
		const orphaned = Object.keys(AUDIT_SUBJECT).filter((action) => !(action in META_KEYS));

		expect(orphaned).toEqual([]);
	});

	it('never reads a meta key its action does not publish', () => {
		// The check `audit-tone` had no equivalent of, and the cheapest one here.
		// `applyMetaFreeze` drops an undeclared key at the write, so a spec naming
		// one renders a blank cell with nothing anywhere to notice — a silent hole
		// in a compliance record. Both the name source and the detail clause read
		// `meta`, so both are checked.
		const bad: string[] = [];

		for (const [action, spec] of Object.entries(AUDIT_SUBJECT)) {
			const declared = META_KEYS[action] ?? [];
			if (spec.name.from === 'meta' && !declared.includes(spec.name.key)) {
				bad.push(`${action} reads meta.${spec.name.key}`);
			}
			if (spec.detail && !declared.includes(DETAIL[spec.detail].metaKey)) {
				bad.push(`${action} details on meta.${DETAIL[spec.detail].metaKey}`);
			}
		}

		expect(bad).toEqual([]);
	});

	it('looks up only the kinds the resolver can probe', () => {
		// `resolveAuditNames` probes staff_user, requester, api_token and document,
		// plus the three tables that resolve *through* to a requester. A spec asking
		// for a lookup of anything else resolves to nothing and silently degrades to
		// the bare noun, which reads as a design choice rather than as a bug.
		const unprobed = Object.entries(AUDIT_SUBJECT)
			.filter(([, spec]) => spec.name.from === 'lookup' && !LOOKUP_KINDS.has(spec.kind))
			.map(([action]) => action);

		expect(unprobed).toEqual([]);
	});

	it('declares a kind the noun map has a word for', () => {
		const unnamed = Object.entries(AUDIT_SUBJECT)
			.filter(([, spec]) => !(spec.kind in SUBJECT_NOUN))
			.map(([action]) => action);

		expect(unnamed).toEqual([]);
	});
});
