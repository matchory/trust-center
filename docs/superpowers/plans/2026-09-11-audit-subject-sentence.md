# Audit subject sentence (`AUDIT-SUBJECT-UNREADABLE`) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The audit log's SUBJECT column reads as a sentence — `l.reiter revoked s.oyelaran@zollern.example` — for every one of the 91 actions `META_KEYS` declares, and the rows reach §9.4's 32px because the wrapped UUID that blew them out is gone.

**Architecture:** Three pieces, and the split is the design. A **client-safe renderer** (`$lib/admin/audit-subject.ts`) holds an exhaustive `Record` over action names, mirroring `audit-tone.ts` — it lives outside `$lib/server/**` because a component renders it, and a unit test importing `META_KEYS` catches the direction the type system cannot see. A **server name resolver** (`$lib/server/audit/subject-names.ts`) supplies only the names the ledger is forbidden to carry, in a fixed number of round trips that does not grow with the page. The **page** joins them. The whole design turns on one finding: 39 of the 91 actions already carry their subject's name in `meta`, frozen as it read on the day, so the join is needed in exactly the places §10 keeps a name out of the event — and nowhere else.

**Tech Stack:** SvelteKit (Svelte 5 runes), Drizzle + postgres-js, Paraglide (inlang message-format), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` §9.4 (A5) — amended by Task 6 with what this plan decided. Findings row `A5-1` and `A5-2` in `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`. Backlog entry `AUDIT-SUBJECT-UNREADABLE` under `## Open` → `### Product gaps`. The figure is `docs/design/admin-redesign/A5.png`.

---

## Global Constraints

- **Nothing is added to `meta`.** CLAUDE.md's append-only invariant: requester personal data appears in `audit_event` only in `ip`, `ua` and `actor_id`, and the UPDATE trigger (`drizzle/0003`, `0004`) only lets those three be *cleared*. A readable subject that names a requester must **join** for it. A plan step that reaches for a new `META_KEYS` entry to make a sentence read better is the wrong step.
- **`queryEvents` is not touched.** The log is keyset-paginated on `seq`, never OFFSET (§5.1). The name resolution runs *after* the page of rows is in hand, from ids gathered in memory.
- **The name resolution is O(1) round trips in the number of rows.** The page renders 100. Seven `inArray` probes on primary keys, each skipped when its id set is empty, issued together. One query per row is the failure mode to design against.
- **`db.execute` does not apply postgres-js's type parsers** (`timestamptz` arrives as text, `int8` as a string). Use the query builder here — every projection in this plan is `text`/`uuid`/`boolean`, and the builder applies the parsers.
- **Action names are permanent.** `translationAction()` and `resolveMetaAction()` in `src/lib/server/admin/actions.ts` own the naming convention. This plan reads them and writes none.
- **Every new or changed string lands in `messages/en.json` and `messages/de.json` together**, in the same commit, in each file's existing sorted order. German is formal (*Sie*). **Insert by hand next to the neighbouring key, not by a sorted-insert script** — `admin_locale_fields_missing` is a multi-line message object and a naive "first key greater than mine" scan lands inside it.
- **Existing `data-testid`s and accessible names are frozen** (spec §10). This plan adds `audit-subject-<id>`; it renames nothing.
- **Build page hrefs with `localizePath()`, never `resolve()`.**
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- **Before trusting an e2e or capture result: `lsof -ti :4173 | xargs kill`.** `reuseExistingServer` is true locally, so a server left listening by an interrupted run serves a **stale build** and photographs code that is not in the working tree.
- `pnpm dev:up` must be running for the integration and e2e suites.
- Baselines to beat, read off the output and not from this line: `pnpm test:unit` 884 passing, `pnpm test:integration` 585, `pnpm test:e2e` 173 passing / 1 skipped.

---

## Decisions this plan carries

Settled in brainstorming, recorded here because the code comments will cite them and §9.4 will state them.

1. **The full sentence, as A5 draws it** — `{actor name} {verb} {subject} — {detail}`. The ACTOR column shows the actor's *type*; the sentence is the only place the actor's *identity* appears, which is what completes phase 6's `A5-4` rather than fighting it. The verb being said twice — once in monospace, once in prose — is A5's own shape and is accepted.
2. **An erased requester reads `erased requester`**, branched on `requester.purged_at`, never the blanked `purged-<uuid>@invalid` address. No date: the ledger already holds exactly one `requester.purged` row naming it, and repeating it on every referencing row is noise in a 32px ledger.
3. **The sentence is translated**, per-verb templates rather than a `{actor} {verb} {subject}` frame, because German moves the participle to the end. `AuditActionName`'s untranslated action name is unaffected — neither half of its reasoning transfers (the sentence is a rendering, not an identifier, and the CSV export carries raw columns with no sentence in it).
4. **Document names render as the slug**, not A5's translated title. A translated title means choosing a locale inside a ledger whose action names are deliberately untranslated; the slug is what an auditor can grep and what the CSV holds.
5. **The detail clause is built only from keys `META_KEYS` already declares.** A5's `— contract ended` and `— consumer mailbox` are a revoke reason and a deny reason no call site records; building them means widening `meta`.
6. **This phase is the audit log only.** The three other surfaces that read audit rows — the document editor's History rail (`A6-7`) and the actor-keyed rails on `/admin/requesters/[id]` and `/admin/requests/[id]` — each have one axis of the sentence fixed by context, so the full sentence is the wrong shape there. `A6-7` stays filed, with that reasoning attached.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/lib/admin/audit-subject.ts` | Create. The exhaustive `Record<action, SubjectSpec>`, the closed `SubjectKind` union, the verb/noun/detail message maps, and `auditSubjectSentence()`. Client-safe: a component imports it, so it may never import `$lib/server/**`. |
| `src/lib/server/audit/subject-names.ts` | Create. `resolveAuditNames(db, rows)` — the names §10 forbids the event to carry, in seven optional index probes. |
| `src/routes/(admin)/admin/audit/+page.server.ts` | Modify. Call the resolver after `queryEvents`; return `names` alongside `events`. |
| `src/routes/(admin)/admin/audit/+page.svelte` | Modify. `subjectCell` renders the sentence. |
| `messages/en.json`, `messages/de.json` | Modify. +104 keys each. |
| `tests/unit/audit-subject.test.ts` | Create. Exhaustiveness against `META_KEYS`, meta-key validity, message coverage, rendering. |
| `tests/integration/audit-subject-names.test.ts` | Create. The resolver against a real database, including the erasure branch. |
| `tests/e2e/admin-audit.spec.ts` | Modify (or create if absent — check first). The sentence is on the page and the rows are 32px. |
| `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` | Modify. §9.4 amendment. |
| `docs/superpowers/backlog.md` | Modify. Close `AUDIT-SUBJECT-UNREADABLE`; amend `A6-7`'s note. |

---

## Task 1: The vocabulary — messages, verbs, nouns, details

The sentence's prose lives in Paraglide. This task lands every string and the three maps that select one, with a test that proves each map is total. Nothing renders yet.

**Files:**
- Create: `src/lib/admin/audit-subject.ts`
- Create: `tests/unit/audit-subject.test.ts`
- Modify: `messages/en.json`, `messages/de.json`

**Interfaces:**
- Produces: `SubjectKind` (closed union, 26 members), `AUDIT_VERB_SENTENCE: Record<AuditVerb, (p: {actor: string; subject: string}) => string>`, `SUBJECT_NOUN: Record<SubjectKind, {named: (p: {name: string}) => string; bare: () => string}>`, `DETAIL: Record<DetailKey, {metaKey: string; render: (value: unknown) => string}>`.
- Consumes: `AuditVerb` and `AUDIT_VERB_TONE` from `$lib/admin/audit-tone` — the verb list is already exhaustive against `META_KEYS` and tested there; do not write a second copy.

- [ ] **Step 1: Write the failing test for message coverage**

Create `tests/unit/audit-subject.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE } from '../../src/lib/admin/audit-tone';
import { AUDIT_VERB_SENTENCE, DETAIL, SUBJECT_KINDS, SUBJECT_NOUN } from '../../src/lib/admin/audit-subject';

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

	it('renders a representative sentence in English', () => {
		const subject = SUBJECT_NOUN.api_token.named({ name: 'SIEM export' });
		expect(AUDIT_VERB_SENTENCE.created({ actor: 'l.reiter', subject })).toBe(
			'l.reiter created API token “SIEM export”'
		);
	});

	it('renders the bare form when there is no name', () => {
		expect(AUDIT_VERB_SENTENCE.deleted({ actor: 'k.ito', subject: SUBJECT_NOUN.label.bare() })).toBe(
			'k.ito deleted a label'
		);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm test:unit tests/unit/audit-subject.test.ts`
Expected: FAIL — `Failed to resolve import "../../src/lib/admin/audit-subject"`.

- [ ] **Step 3: Add the English messages**

Add these to `messages/en.json`, each in its sorted position by hand. 104 keys.

**31 verb templates** (`audit_sentence_<verb>`), each taking `{actor}` and `{subject}`. A template need not use both — `requester.signed_in`'s subject *is* its actor, so naming it twice would be noise:

| key suffix | English |
| --- | --- |
| `approved` | `{actor} approved {subject}` |
| `archived` | `{actor} archived {subject}` |
| `asserted` | `{actor} asserted {subject}` |
| `confirmed` | `{actor} confirmed {subject}` |
| `created` | `{actor} created {subject}` |
| `deleted` | `{actor} deleted {subject}` |
| `denied` | `{actor} denied {subject}` |
| `disabled` | `{actor} disabled {subject}` |
| `downloaded` | `{actor} downloaded {subject}` |
| `generated` | `{actor} generated {subject}` |
| `info_requested` | `{actor} asked for more information on {subject}` |
| `invited` | `{actor} invited {subject}` |
| `login_failed` | `a sign-in by {actor} failed` |
| `logout` | `{actor} signed out` |
| `pending` | `{subject} is waiting for review` |
| `published` | `{actor} published {subject}` |
| `purged` | `{actor} erased {subject}` |
| `recorded` | `{actor} recorded {subject}` |
| `requested` | `{actor} requested {subject}` |
| `retired` | `{actor} retired {subject}` |
| `retracted` | `{actor} retracted {subject}` |
| `revoked` | `{actor} revoked {subject}` |
| `sign_in_requested` | `{actor} asked for a sign-in link` |
| `signed_in` | `{actor} signed in` |
| `signed_out` | `{actor} signed out` |
| `submitted` | `{actor} submitted {subject}` |
| `succeeded` | `{actor} signed in` |
| `topics_changed` | `{actor} changed the topics on {subject}` |
| `unsubscribed` | `{actor} unsubscribed from {subject}` |
| `updated` | `{actor} updated {subject}` |
| `uploaded` | `{actor} uploaded {subject}` |

**26 named nouns** (`audit_subject_<kind>_named`, param `{name}`) and **26 bare nouns** (`audit_subject_<kind>`, no param). Every German object is accusative, because every verb template above takes one:

| kind | en named | en bare |
| --- | --- | --- |
| `access_grant` | `{name}` | `a grant` |
| `access_group` | `group {name}` | `a group` |
| `access_request` | `the request from {name}` | `a request` |
| `access_rule` | `access rule {name}` | `an access rule` |
| `answer` | `FAQ answer {name}` | `an FAQ answer` |
| `api_token` | `API token “{name}”` | `an API token` |
| `audit_export` | `an audit log export` | `an audit log export` |
| `certification` | `certification {name}` | `a certification` |
| `company` | `the report for {name}` | `a company report` |
| `control` | `control {name}` | `a control` |
| `control_group` | `control group {name}` | `a control group` |
| `document` | `document {name}` | `a document` |
| `document_category` | `category {name}` | `a category` |
| `document_file` | `the file on {name}` | `a document file` |
| `event_endpoint` | `endpoint {name}` | `an endpoint` |
| `label` | `label {name}` | `a label` |
| `nda_acceptance` | `the signature by {name}` | `a signature` |
| `nda_template` | `agreement {name}` | `an agreement` |
| `nda_template_version` | `agreement version {name}` | `an agreement version` |
| `request_export` | `a request queue export` | `a request queue export` |
| `requester` | `{name}` | `a requester` |
| `setting` | `the {name} settings` | `the settings` |
| `staff` | `{name}` | `a staff member` |
| `subprocessor` | `subprocessor {name}` | `a subprocessor` |
| `subscription` | `a subscription` | `a subscription` |
| `update_post` | `update {name}` | `an update` |

**6 actor fallbacks** (`audit_actor_<type>`), used when `actor_id` resolves to no name — which includes the erased case, because `purgeRequester` nulls `actor_id`:

| key suffix | English |
| --- | --- |
| `staff` | `a staff member` |
| `staff_unresolved` | `an unrecognised sign-in` |
| `requester` | `a requester` |
| `subscriber` | `a subscriber` |
| `system` | `the system` |
| `api_token` | `an API token` |

**1 erasure noun** — `audit_subject_erased`: `erased requester`.

**13 detail clauses** (`audit_detail_<key>`), rendered after an em dash:

| key suffix | meta key | English |
| --- | --- | --- |
| `changed` | `changed` | `{count} changes` |
| `document_count` | `documentCount` | `{count} documents` |
| `events_pseudonymized` | `eventsPseudonymized` | `{count} events pseudonymised` |
| `filename` | `filename` | `{filename}` |
| `locales` | `locales` | `{locales}` |
| `pattern` | `pattern` | `{pattern}` |
| `reason` | `reason` | `{reason}` |
| `role` | `role` | `{role}` |
| `row_count` | `rowCount` | `{count} rows` |
| `term_days` | `termDays` | `{count} days` |
| `tiers` | `tiers` | `{tiers}` |
| `topic_count` | `topicCount` | `{count} topics` |
| `version` | `version` | `version {version}` |

**1 fallback** — `audit_sentence_unknown`: `{actor} · {action}`. Load-bearing rather than defensive, for the same reason `auditTone`'s neutral fallback is: `audit_event` is append-only and never pruned, so it holds rows written by every version that ever ran, including actions a later release stopped declaring.

- [ ] **Step 4: Add the German messages**

Same 104 keys in `messages/de.json`. Formal *Sie*; perfect tense with the participle at the end, which is why these are per-verb templates and not one frame.

| key suffix | German |
| --- | --- |
| `approved` | `{actor} hat {subject} genehmigt` |
| `archived` | `{actor} hat {subject} archiviert` |
| `asserted` | `{actor} hat {subject} gesetzt` |
| `confirmed` | `{actor} hat {subject} bestätigt` |
| `created` | `{actor} hat {subject} angelegt` |
| `deleted` | `{actor} hat {subject} gelöscht` |
| `denied` | `{actor} hat {subject} abgelehnt` |
| `disabled` | `{actor} hat {subject} deaktiviert` |
| `downloaded` | `{actor} hat {subject} heruntergeladen` |
| `generated` | `{actor} hat {subject} erzeugt` |
| `info_requested` | `{actor} hat zu {subject} nachgefragt` |
| `invited` | `{actor} hat {subject} eingeladen` |
| `login_failed` | `Eine Anmeldung von {actor} ist fehlgeschlagen` |
| `logout` | `{actor} hat sich abgemeldet` |
| `pending` | `{subject} wartet auf Prüfung` |
| `published` | `{actor} hat {subject} veröffentlicht` |
| `purged` | `{actor} hat {subject} unwiderruflich gelöscht` |
| `recorded` | `{actor} hat {subject} erfasst` |
| `requested` | `{actor} hat {subject} angefordert` |
| `retired` | `{actor} hat {subject} außer Dienst gestellt` |
| `retracted` | `{actor} hat {subject} zurückgenommen` |
| `revoked` | `{actor} hat {subject} widerrufen` |
| `sign_in_requested` | `{actor} hat einen Anmeldelink angefordert` |
| `signed_in` | `{actor} hat sich angemeldet` |
| `signed_out` | `{actor} hat sich abgemeldet` |
| `submitted` | `{actor} hat {subject} eingereicht` |
| `succeeded` | `{actor} hat sich angemeldet` |
| `topics_changed` | `{actor} hat die Themen von {subject} geändert` |
| `unsubscribed` | `{actor} hat {subject} abbestellt` |
| `updated` | `{actor} hat {subject} aktualisiert` |
| `uploaded` | `{actor} hat {subject} hochgeladen` |

Nouns, accusative:

| kind | de named | de bare |
| --- | --- | --- |
| `access_grant` | `{name}` | `eine Freigabe` |
| `access_group` | `die Gruppe {name}` | `eine Gruppe` |
| `access_request` | `die Anfrage von {name}` | `eine Anfrage` |
| `access_rule` | `die Zugriffsregel {name}` | `eine Zugriffsregel` |
| `answer` | `die FAQ-Antwort {name}` | `eine FAQ-Antwort` |
| `api_token` | `das API-Token „{name}“` | `ein API-Token` |
| `audit_export` | `einen Audit-Log-Export` | `einen Audit-Log-Export` |
| `certification` | `die Zertifizierung {name}` | `eine Zertifizierung` |
| `company` | `den Bericht für {name}` | `einen Unternehmensbericht` |
| `control` | `die Maßnahme {name}` | `eine Maßnahme` |
| `control_group` | `die Maßnahmengruppe {name}` | `eine Maßnahmengruppe` |
| `document` | `das Dokument {name}` | `ein Dokument` |
| `document_category` | `die Kategorie {name}` | `eine Kategorie` |
| `document_file` | `die Datei zu {name}` | `eine Dokumentdatei` |
| `event_endpoint` | `den Endpunkt {name}` | `einen Endpunkt` |
| `label` | `das Label {name}` | `ein Label` |
| `nda_acceptance` | `die Unterzeichnung von {name}` | `eine Unterzeichnung` |
| `nda_template` | `die Vereinbarung {name}` | `eine Vereinbarung` |
| `nda_template_version` | `die Vereinbarungsversion {name}` | `eine Vereinbarungsversion` |
| `request_export` | `einen Export der Anfrageliste` | `einen Export der Anfrageliste` |
| `requester` | `{name}` | `eine anfragende Person` |
| `setting` | `die Einstellungen „{name}“` | `die Einstellungen` |
| `staff` | `{name}` | `ein Teammitglied` |
| `subprocessor` | `den Unterauftragsverarbeiter {name}` | `einen Unterauftragsverarbeiter` |
| `subscription` | `ein Abonnement` | `ein Abonnement` |
| `update_post` | `die Meldung {name}` | `eine Meldung` |

Actor fallbacks: `staff` `ein Teammitglied`, `staff_unresolved` `eine unbekannte Anmeldung`, `requester` `eine anfragende Person`, `subscriber` `eine abonnierende Person`, `system` `das System`, `api_token` `ein API-Token`. Erasure noun: `gelöschte anfragende Person`.

Details: `changed` `{count} Änderungen`, `document_count` `{count} Dokumente`, `events_pseudonymized` `{count} Ereignisse pseudonymisiert`, `filename` `{filename}`, `locales` `{locales}`, `pattern` `{pattern}`, `reason` `{reason}`, `role` `{role}`, `row_count` `{count} Zeilen`, `term_days` `{count} Tage`, `tiers` `{tiers}`, `topic_count` `{count} Themen`, `version` `Version {version}`. Fallback: `{actor} · {action}`.

- [ ] **Step 5: Compile the catalogs and confirm both parse**

Run: `pnpm check`
Expected: Paraglide compiles; `svelte-check` reports no new errors. A JSON syntax error in either catalog fails here, which is why this step is before any TypeScript.

- [ ] **Step 6: Write the three maps**

Create `src/lib/admin/audit-subject.ts` with the module comment, `SUBJECT_KINDS`, and the three maps. The comment must say why the file is here rather than in `$lib/server/**` (a component renders it and may never import a server module) and that the unit test is what imports `META_KEYS`.

```ts
import { m } from '$lib/paraglide/messages.js';
import type { AuditVerb } from './audit-tone';

/**
 * The 26 kinds of thing an audit event can be *about*, as a closed union.
 *
 * Not read from `audit_event.subject_type` at runtime, because nothing in the
 * codebase declares that column's vocabulary — `META_KEYS` keys on actions, so
 * actions are the only key space an exhaustiveness test can hold a line on.
 * Each `AUDIT_SUBJECT` entry declares its kind, and that declaration does two
 * jobs: it picks the noun, and it tells `resolveAuditNames` which table to
 * probe when the event is forbidden to carry the name itself.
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

/** One template per verb, not one frame with a `{verb}` slot: German moves the
 *  participle to the end, so the word order is part of the translation. */
export const AUDIT_VERB_SENTENCE = {
	approved: m.audit_sentence_approved,
	archived: m.audit_sentence_archived
	// … all 31, in the order AUDIT_VERB_TONE declares them
} as const satisfies Record<AuditVerb, unknown>;

/** Both forms for every kind. A kind named today stops being named the moment
 *  its row is deleted, and the bare form is what the ledger falls back to. */
export const SUBJECT_NOUN: Record<SubjectKind, { named: (p: { name: string }) => string; bare: () => string }> = {
	access_grant: { named: m.audit_subject_access_grant_named, bare: m.audit_subject_access_grant }
	// … all 26
};

/** A detail clause and the one `meta` key it reads. The key is declared here so
 *  the unit test can check it against `META_KEYS[action]` — a clause naming a
 *  key its action never publishes would render a blank the type system cannot
 *  see. */
export const DETAIL = {
	version: { metaKey: 'version', render: (v: unknown) => m.audit_detail_version({ version: String(v) }) }
	// … all 13
} as const;

export type DetailKey = keyof typeof DETAIL;
```

- [ ] **Step 7: Run the test**

Run: `pnpm test:unit tests/unit/audit-subject.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 8: Lint and commit**

```bash
npx prettier --write src/lib/admin/audit-subject.ts tests/unit/audit-subject.test.ts messages/en.json messages/de.json
pnpm lint
git add src/lib/admin/audit-subject.ts tests/unit/audit-subject.test.ts messages/en.json messages/de.json
git commit -m "feat(audit): the sentence vocabulary — 31 verb templates, 26 nouns, 13 details"
```

---

## Task 2: The exhaustive action map

The map that makes a new action a failing test rather than a blank cell. This is the `audit-tone.ts` pairing the backlog entry asks for, and the meta-key check is the part `audit-tone` could not have.

**Files:**
- Modify: `src/lib/admin/audit-subject.ts`
- Modify: `tests/unit/audit-subject.test.ts`

**Interfaces:**
- Produces: `AUDIT_SUBJECT: Record<string, SubjectSpec>` where

```ts
/** Where a subject's name comes from. The three sources are not alternatives —
 *  each action has exactly one, decided by what §10 permits the event to hold. */
export type NameSource =
	/** `meta[key]`, frozen at write time. The name **as it read on the day**,
	 *  which is strictly better than a join — `access/attribution.ts` makes this
	 *  argument about rule patterns and it holds here. 39 of the 91 actions. */
	| { readonly from: 'meta'; readonly key: string }
	/** `subject_id` is already the name: a company domain, a settings key. */
	| { readonly from: 'id' }
	/** Resolved server-side, because §10 forbids the event to carry it. */
	| { readonly from: 'lookup' }
	/** There is no name and there never was — the noun alone. */
	| { readonly from: 'none' };

export interface SubjectSpec {
	readonly kind: SubjectKind;
	readonly name: NameSource;
	readonly detail?: DetailKey;
}
```

- [ ] **Step 1: Write the failing exhaustiveness test**

Append to `tests/unit/audit-subject.test.ts`:

```ts
import { AUDIT_SUBJECT, DETAIL } from '../../src/lib/admin/audit-subject';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';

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

	it('looks up only the four kinds the resolver can probe', () => {
		// `resolveAuditNames` probes staff_user, requester, api_token and document,
		// plus the three tables that resolve *through* to a requester. A spec asking
		// for a lookup of anything else resolves to nothing and silently degrades to
		// the bare noun, which looks like a design choice rather than a bug.
		const PROBED = new Set([
			'access_grant',
			'access_request',
			'api_token',
			'document',
			'document_file',
			'nda_acceptance',
			'requester',
			'staff'
		]);
		const unprobed = Object.entries(AUDIT_SUBJECT)
			.filter(([, spec]) => spec.name.from === 'lookup' && !PROBED.has(spec.kind))
			.map(([action]) => action);
		expect(unprobed).toEqual([]);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm test:unit tests/unit/audit-subject.test.ts`
Expected: FAIL — `AUDIT_SUBJECT` is not exported, or (once stubbed) the first test lists all 91 actions.

- [ ] **Step 3: Write the map**

Add `AUDIT_SUBJECT` to `src/lib/admin/audit-subject.ts`, one entry per action, grouped with the same section comments `META_KEYS` uses so the two files read side by side. Shorthand helpers keep each line to one:

```ts
const meta = (key: string) => ({ from: 'meta', key }) as const;
const id = { from: 'id' } as const;
const lookup = { from: 'lookup' } as const;
const none = { from: 'none' } as const;

export const AUDIT_SUBJECT: Record<string, SubjectSpec> = {
	// --- Access requests ---------------------------------------------------
	// The name is a requester's address, which §10 confines to ip/ua/actor_id.
	// It is not in the event and cannot be put there: every one of these is a
	// lookup, and that is the constraint this whole module was built around.
	'access_request.submitted': { kind: 'access_request', name: lookup, detail: 'document_count' },
	'access_request.pending': { kind: 'access_request', name: lookup },
	'access_request.approved': { kind: 'access_request', name: lookup, detail: 'tiers' },
	'access_request.denied': { kind: 'access_request', name: lookup, detail: 'tiers' },
	'access_request.info_requested': { kind: 'access_request', name: lookup },

	// --- Grants, requesters, erasure ---------------------------------------
	'access_grant.invited': { kind: 'access_grant', name: lookup, detail: 'term_days' },
	'access_grant.revoked': { kind: 'access_grant', name: lookup },
	'requester.sign_in_requested': { kind: 'requester', name: lookup },
	'requester.signed_in': { kind: 'requester', name: lookup },
	'requester.signed_out': { kind: 'requester', name: lookup },
	'requester.purged': { kind: 'requester', name: lookup, detail: 'events_pseudonymized' },

	// --- Access rules ------------------------------------------------------
	// `pattern` is in the event, frozen. A rule is editable and deletable, so
	// the pattern as it read on the day is the honest one — the same argument
	// `access/attribution.ts` makes about which rule decided a request.
	'access_rule.created': { kind: 'access_rule', name: meta('pattern') },
	'access_rule.updated': { kind: 'access_rule', name: meta('pattern') },
	'access_rule.deleted': { kind: 'access_rule', name: meta('pattern') },

	// --- Labels and CRM facts ----------------------------------------------
	// `label.deleted` declares no keys and its row is gone, so there is nothing
	// to name and nothing to look up: `a label` is the whole honest sentence.
	'label.created': { kind: 'label', name: meta('key') },
	'label.deleted': { kind: 'label', name: none },
	'api.fact.asserted': { kind: 'label', name: meta('label'), detail: 'pattern' },
	'api.fact.retracted': { kind: 'label', name: meta('label'), detail: 'pattern' },
	'api.fact.deleted': { kind: 'label', name: none, detail: 'pattern' },

	// --- Inbound API tokens -------------------------------------------------
	// `revoked` declares nothing, but a revoked token keeps its row — unlike a
	// deleted label — so this one is a lookup rather than a bare noun.
	'api_token.created': { kind: 'api_token', name: meta('name') },
	'api_token.revoked': { kind: 'api_token', name: lookup },

	// … the remaining 70, same shape
};
```

Rules for filling in the remaining 70, applied in this order:

1. **Does `META_KEYS[action]` declare a name-bearing key** (`slug`, `pattern`, `key`, `name`, `version`, `label`)? Use `meta(key)`. This covers 39 actions and needs no query.
2. **Is `subject_id` itself the name?** `access_report.generated` (a domain) and `settings.*.updated` (`access`, `branding`) — use `id`.
3. **Is the kind one of the eight the resolver probes, and does the row survive the action?** Use `lookup`. This is every requester-shaped subject, `staff.*`, `api_token.revoked`, and the document families.
4. **Otherwise `none`** — every `.deleted` whose row is gone and whose `meta` is empty, every `.translation.updated` outside the document family, and `subscription.*`.

Add `detail` only where `META_KEYS[action]` already declares the key the clause reads. Step 1's third test is what catches a mistake here, and it will name the action.

- [ ] **Step 4: Run the tests**

Run: `pnpm test:unit tests/unit/audit-subject.test.ts`
Expected: PASS, 8 tests. If the first test still lists actions, it prints exactly which — add those lines.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/lib/admin/audit-subject.ts tests/unit/audit-subject.test.ts
pnpm lint
git add src/lib/admin/audit-subject.ts tests/unit/audit-subject.test.ts
git commit -m "feat(audit): an exhaustive subject map over all 91 declared actions"
```

---

## Task 3: Sentence assembly

The function the component calls. Pure, synchronous, and total — every input produces a sentence.

**Files:**
- Modify: `src/lib/admin/audit-subject.ts`
- Modify: `tests/unit/audit-subject.test.ts`

**Interfaces:**
- Produces:

```ts
/** One resolved name. `erased` is the branch A5 does not draw. */
export interface AuditName {
	readonly label: string | null;
	readonly erased: boolean;
}

/** Every name a page of rows needs, keyed `<kind>:<id>`. */
export type AuditNames = Record<string, AuditName>;

export interface SentenceRow {
	readonly action: string;
	readonly actorType: string;
	readonly actorId: string | null;
	readonly subjectType: string | null;
	readonly subjectId: string | null;
	readonly meta: Record<string, unknown> | null;
}

export function auditSubjectSentence(row: SentenceRow, names: AuditNames): string;
```

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/audit-subject.test.ts`:

```ts
import { auditSubjectSentence } from '../../src/lib/admin/audit-subject';

const row = (over: Partial<SentenceRow> = {}): SentenceRow => ({
	action: 'access_grant.revoked',
	actorType: 'staff',
	actorId: 'staff-1',
	subjectType: 'access_grant',
	subjectId: 'grant-1',
	meta: null,
	...over
});

describe('the audit sentence', () => {
	it('names the actor and the subject', () => {
		expect(
			auditSubjectSentence(row(), {
				'staff:staff-1': { label: 'l.reiter', erased: false },
				'access_grant:grant-1': { label: 's.oyelaran@zollern.example', erased: false }
			})
		).toBe('l.reiter revoked s.oyelaran@zollern.example');
	});

	it('reads a name out of meta without any lookup', () => {
		// 39 of the 91 actions land here, and it is the cheaper half of the design:
		// `pattern` is the rule's name as it read on the day of the event.
		expect(
			auditSubjectSentence(
				row({ action: 'access_rule.created', subjectType: 'access_rule', meta: { pattern: '*.acme.example' } }),
				{ 'staff:staff-1': { label: 'l.reiter', erased: false } }
			)
		).toBe('l.reiter created access rule *.acme.example');
	});

	it('says `erased requester` rather than the blanked address', () => {
		// The branch A5 does not draw. `purgeRequester` blanks the row rather than
		// deleting it, so a naive join prints `purged-<uuid>@invalid` into a
		// compliance record — worse than the UUID it replaced.
		expect(
			auditSubjectSentence(row(), {
				'staff:staff-1': { label: 'k.ito', erased: false },
				'access_grant:grant-1': { label: null, erased: true }
			})
		).toBe('k.ito revoked erased requester');
	});

	it('falls back to the actor type when actor_id resolves to nothing', () => {
		// `purgeRequester` nulls `actor_id`, so an erased actor has no id at all —
		// and neither does an anonymous public download, which writes
		// `{type: 'requester', id: null}`. The two are indistinguishable by
		// construction and the sentence must not claim to tell them apart.
		expect(
			auditSubjectSentence(
				row({ action: 'document.downloaded', actorType: 'requester', actorId: null, subjectType: 'document_file', subjectId: 'file-1' }),
				{ 'document_file:file-1': { label: 'soc2-type-ii', erased: false } }
			)
		).toBe('a requester downloaded the file on soc2-type-ii');
	});

	it('falls back to the bare noun when a lookup finds nothing', () => {
		expect(auditSubjectSentence(row(), { 'staff:staff-1': { label: 'l.reiter', erased: false } })).toBe(
			'l.reiter revoked a grant'
		);
	});

	it('appends a detail clause when the action declares one', () => {
		expect(
			auditSubjectSentence(
				row({ action: 'settings.branding.updated', subjectType: 'setting', subjectId: 'branding', meta: { changed: 3 } }),
				{ 'staff:staff-1': { label: 'l.reiter', erased: false } }
			)
		).toBe('l.reiter updated the branding settings — 3 changes');
	});

	it('renders an action it has never seen rather than throwing', () => {
		// Reachable from the page, not from a write: `recordEvent` refuses an
		// undeclared action, but the log is append-only and holds rows written by
		// every version that ever ran — including one whose action name a later
		// release stopped declaring.
		expect(
			auditSubjectSentence(row({ action: 'something.invented' }), {
				'staff:staff-1': { label: 'l.reiter', erased: false }
			})
		).toBe('l.reiter · something.invented');
	});

	it('renders every declared action without throwing and without a blank', () => {
		// The sweep. Not a snapshot — a snapshot of 91 sentences is a file nobody
		// reads and every message edit rewrites. This asserts the two properties
		// that actually matter: it never throws, and it never produces the empty
		// string or a stray `undefined` from a missing message.
		for (const action of Object.keys(META_KEYS)) {
			const sentence = auditSubjectSentence(row({ action, subjectType: null, subjectId: null, meta: {} }), {});
			expect(sentence, action).toBeTruthy();
			expect(sentence, action).not.toContain('undefined');
		}
	});
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `pnpm test:unit tests/unit/audit-subject.test.ts`
Expected: FAIL — `auditSubjectSentence is not a function`.

- [ ] **Step 3: Implement**

```ts
/** The actor's identity, which is the one thing the ACTOR column no longer
 *  carries: phase 6 took the uuid out of that cell (A5-4) because it was half
 *  of what kept these rows off 32px, and A5's design is that the *name*
 *  reappears here. Falls back to the type word, which is also what an erased
 *  actor reads as — `purgeRequester` nulls `actor_id`, so there is no id to
 *  resolve and no way to tell an erased requester from one who was never
 *  identified. §9.4 records that ambiguity rather than papering over it. */
function actorName(row: SentenceRow, names: AuditNames): string { /* … */ }

/** The subject phrase: the noun, named when the event or a lookup can name it,
 *  bare when neither can. */
function subjectPhrase(spec: SubjectSpec, row: SentenceRow, names: AuditNames): string { /* … */ }

export function auditSubjectSentence(row: SentenceRow, names: AuditNames): string {
	const spec = AUDIT_SUBJECT[row.action];
	const actor = actorName(row, names);
	if (!spec) return m.audit_sentence_unknown({ actor, action: row.action });

	const verb = row.action.slice(row.action.lastIndexOf('.') + 1);
	const template = AUDIT_VERB_SENTENCE[verb as AuditVerb] ?? null;
	if (!template) return m.audit_sentence_unknown({ actor, action: row.action });

	const sentence = template({ actor, subject: subjectPhrase(spec, row, names) });
	const detail = spec.detail ? detailClause(spec.detail, row.meta) : null;
	return detail ? `${sentence} — ${detail}` : sentence;
}
```

`detailClause` returns `null` when the key is absent from `meta` — a nullable declared key is normal (`filterAction` is null on an unfiltered export), and a dangling em dash is worse than no clause.

- [ ] **Step 4: Run the tests**

Run: `pnpm test:unit tests/unit/audit-subject.test.ts`
Expected: PASS, 16 tests.

- [ ] **Step 5: Run the whole unit suite**

Run: `pnpm test:unit`
Expected: 884 + 16 = 900 passing. Read the number off the output; do not report this line.

- [ ] **Step 6: Commit**

```bash
npx prettier --write src/lib/admin/audit-subject.ts tests/unit/audit-subject.test.ts
pnpm lint
git add src/lib/admin/audit-subject.ts tests/unit/audit-subject.test.ts
git commit -m "feat(audit): assemble the subject sentence, including the erased branch"
```

---

## Task 4: The server-side name resolution

The half the invariant forces. Seven optional index probes, issued together, none of which grows with the page.

**Files:**
- Create: `src/lib/server/audit/subject-names.ts`
- Create: `tests/integration/audit-subject-names.test.ts`

**Interfaces:**
- Consumes: `AuditNames` from `$lib/admin/audit-subject` (a type-only import — the *server* importing a client-safe module is fine; the forbidden direction is the other one).
- Produces: `resolveAuditNames(db: Db, rows: readonly AuditEventRow[]): Promise<AuditNames>`.

- [ ] **Step 1: Write the failing integration test**

Create `tests/integration/audit-subject-names.test.ts`. Follow `tests/integration/facts.test.ts` for the fixture and cleanup idiom — **delete only rows this file created**, and enumerate the referencing set before writing the cleanup (`access_request` and `access_grant` both reference `requester`; `audit_event` cannot be deleted from at all, which is what makes scoping mandatory here rather than merely polite).

```ts
it('names a staff actor and a grant holder in one resolution', async () => {
	const names = await resolveAuditNames(db, [grantRevokedRow]);
	expect(names[`staff:${staffId}`]).toEqual({ label: 'l.reiter@matchory.com', erased: false });
	expect(names[`access_grant:${grantId}`]).toEqual({ label: 'holder@zollern.example', erased: false });
});

it('reports an erased requester as erased and never returns the blanked address', async () => {
	await purgeRequester(db, { requesterId, staffUserId: staffId, ip: null, storage });
	const names = await resolveAuditNames(db, [grantRevokedRow]);
	expect(names[`access_grant:${grantId}`]).toEqual({ label: null, erased: true });
	// The assertion that matters: `purgeRequester` blanks rather than deletes,
	// so the failure mode is a resolver that cheerfully publishes
	// `purged-<uuid>@invalid` into the ledger.
	expect(JSON.stringify(names)).not.toContain('@invalid');
});

it('issues no query at all for a page whose names are all in meta', async () => {
	// The design's cheaper half, asserted rather than assumed. A page of
	// `access_rule.*` rows carries its own names, so the resolver must not reach
	// the database — captured through a drizzle `logger`, the shape
	// `queue-plan.test.ts` uses.
	const statements = await captureQueries(() => resolveAuditNames(db, [ruleCreatedRow]));
	expect(statements).toEqual([]);
});

it('resolves a hundred rows in a bounded number of queries', async () => {
	// The constraint §5.1 is really about: a resolver that grows with the page
	// is a hundred round trips behind a keyset pager that exists to avoid one
	// count. Seven is the number of probes; the assertion is that it does not
	// scale with rows.
	const statements = await captureQueries(() => resolveAuditNames(db, hundredMixedRows));
	expect(statements.length).toBeLessThanOrEqual(7);
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `pnpm test:integration tests/integration/audit-subject-names.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the resolver**

Create `src/lib/server/audit/subject-names.ts`. The module comment states the invariant it exists to serve and why this is not a widening of `meta`.

```ts
/**
 * The names the ledger is forbidden to carry.
 *
 * Requester personal data appears in `audit_event` only in `ip`, `ua` and
 * `actor_id` — never in `meta`, never in `subject_id` — because those three are
 * the only columns the erasure path may clear (spec §10, drizzle/0003, 0004).
 * So a subject column that reads `l.reiter revoked s.oyelaran@zollern.example`
 * cannot read the address out of the event. It joins for it, from an id, at
 * render time. Widening `meta` instead would put an address into a column that
 * can never be corrected, which is the thing the whole audit design is built
 * not to do.
 *
 * Seven probes, each on a primary key, each skipped when its id set is empty,
 * all issued together. **None of them grows with the page.** The log is
 * keyset-paginated on `seq` (§5.1) and renders 100 rows; a resolver that ran
 * once per row would cost more than the count query the pager exists to avoid.
 *
 * Only four tables are read — `staff_user`, `requester`, `api_token`,
 * `document` — plus the three that resolve *through* to a requester. Every
 * other subject either carries its name in `meta`, frozen as it read on the
 * day, or has no name left to find. `audit-subject.ts` decides which; this file
 * only answers what it asks for.
 */
export async function resolveAuditNames(db: Db, rows: readonly AuditEventRow[]): Promise<AuditNames> {
	// Gathered in memory from the page already in hand — the query that produced
	// these rows is untouched, so the keyset on `seq` is untouched.
	const ids = collectIds(rows);
	const probes = await Promise.all([
		probeStaff(db, ids.staff),
		probeRequesters(db, ids.requester),
		probeTokens(db, ids.api_token),
		probeDocuments(db, ids.document),
		probeThroughRequester(db, 'access_request', ids.access_request),
		probeThroughRequester(db, 'access_grant', ids.access_grant),
		probeThroughRequester(db, 'nda_acceptance', ids.nda_acceptance)
	]);
	return Object.assign({}, ...probes);
}
```

Three details that are load-bearing:

- **`collectIds` asks `AUDIT_SUBJECT` what each row needs**, rather than switching on `subjectType` a second time. One declaration, two uses — a row whose spec says `meta` or `none` contributes no id, which is what makes the third test's empty-query case true by construction rather than by accident.
- **The requester probe reads `purged_at IS NOT NULL` as the `erased` flag and returns `label: null` when it is set.** Never the blanked address. Same for the three that resolve through.
- **`access_request` needs a `COALESCE`**: an unverified request has `requester_id` NULL and the typed address in `submitted_email` (`access.ts`'s check constraint enforces exactly one of the two). Take the requester's address when there is one, `submitted_email` otherwise, and `erased` only when a requester row exists and is purged.
- **`document_file` resolves to the document's slug via `meta->>'documentId'`**, written into the map under `document_file:<fileId>` so the component stays dumb. `document.downloaded` and `document_file.*` are the rows §9.4's `info` tone exists for — "who exported what" — so they are worth the probe.

- [ ] **Step 4: Run the integration tests**

Run: `pnpm test:integration tests/integration/audit-subject-names.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Run the suite shuffled**

Run: `pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=1`
Expected: 585 + 4 = 589 passing. The shuffle is not optional: the suite shares one database, and a file that passes only under vitest's default size-descending order passes for no reason at all. Note the exact flag spelling — `--sequence.shuffle --sequence.shuffle.tests` crashes vitest 4 before it runs anything.

- [ ] **Step 6: Commit**

```bash
npx prettier --write src/lib/server/audit/subject-names.ts tests/integration/audit-subject-names.test.ts
pnpm lint
git add src/lib/server/audit/subject-names.ts tests/integration/audit-subject-names.test.ts
git commit -m "feat(audit): resolve the names §10 forbids the ledger to carry"
```

---

## Task 5: Wire the page

**Files:**
- Modify: `src/routes/(admin)/admin/audit/+page.server.ts`
- Modify: `src/routes/(admin)/admin/audit/+page.svelte:139-144` (the `subjectCell` snippet)
- Modify: `tests/e2e/admin-audit.spec.ts` — **check whether this file exists first**; if the audit log's e2e assertions live elsewhere, add to that file rather than creating a second one.

**Interfaces:**
- Consumes: `resolveAuditNames` (Task 4), `auditSubjectSentence` (Task 3).
- Produces: `data.names: AuditNames` on the audit page's payload.

- [ ] **Step 1: Add the resolution to the load**

In `+page.server.ts`, after `const page = rows.slice(0, PAGE_SIZE);`:

```ts
// Resolved from the page already in hand, so `queryEvents` and its keyset on
// `seq` are untouched (§5.1). Only the hundred rows on screen — the `+1`
// probe row is sliced off above and must not pull a name nobody renders.
const names = await resolveAuditNames(getDb(), page);
```

and return `names` beside `events`.

- [ ] **Step 2: Replace `subjectCell`**

```svelte
<!-- A5 draws the subject as a **sentence** — `l.reiter revoked
     s.oyelaran@zollern.example` — where the build drew a subject type over a
     raw uuid. That uuid was the other half of what kept these rows off §9.4's
     32px (A5-4 removed the actor's); this removes the last of it, and the
     density prop phase 5 applied starts producing the height it always
     specified. `$lib/admin/audit-subject.ts` carries the reasoning. -->
{#snippet subjectCell(row: Row)}
	<span class="whitespace-nowrap" data-testid="audit-subject-{row.id}">
		{auditSubjectSentence(row, data.names)}
	</span>
{/snippet}
```

`whitespace-nowrap` is the point, not decoration: a wrapped cell is exactly the 32px failure this phase exists to fix. `DataTable` already scrolls horizontally below `md`.

- [ ] **Step 3: Write the e2e assertions**

```ts
test('the subject column reads as a sentence', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/audit');
	const subject = page.getByTestId(/^audit-subject-/).first();
	await expect(subject).toBeVisible();
	// A positive assertion, not an absence: `toHaveCount(0)` on a uuid pattern is
	// satisfied the instant it is evaluated and would pass whatever the server
	// did. Assert the sentence *arrives*, then that it is not a uuid.
	await expect(subject).not.toHaveText(/^[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test('the rows are the 32px §9.4 specifies', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/audit');
	const row = page.locator('tbody tr').first();
	const box = await row.boundingBox();
	// 33, not 32: a 1px border and sub-pixel rounding. The failure this catches
	// is a wrapped cell, which is ~48px and not a rounding question.
	expect(box!.height).toBeLessThanOrEqual(33);
});
```

- [ ] **Step 4: Kill the stale server, then run**

```bash
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-audit.spec.ts --project=app
```

Expected: PASS. `reuseExistingServer` is true locally — without the kill, a server left by an interrupted run serves a stale build and the result proves nothing.

- [ ] **Step 5: Mutate to prove the test works**

Temporarily revert `subjectCell` to render `row.subjectId`, re-run (kill 4173 first), and confirm **both** new tests fail. Then restore. A test that passes against the defect it was written for is not a test — CLAUDE.md records two occasions where a conclusion was offered that had not been earned.

- [ ] **Step 6: Full suite**

```bash
pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration
lsof -ti :4173 | xargs kill; pnpm test:e2e
```

Expected: green. Read every number off the output.

- [ ] **Step 7: Commit**

```bash
npx prettier --write "src/routes/(admin)/admin/audit/+page.server.ts" "src/routes/(admin)/admin/audit/+page.svelte" tests/e2e/admin-audit.spec.ts
git add -A
git commit -m "feat(audit): A5's subject sentence on the ledger, and the 32px rows it unblocks"
```

---

## Task 6: Photograph it, amend §9.4, close the entry

**Files:**
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` (§9.4)
- Modify: `docs/superpowers/backlog.md`

- [ ] **Step 1: Capture**

```bash
lsof -ti :4173 | xargs kill
SHOTS=1 pnpm test:e2e tests/e2e/shots.spec.ts --project=app
```

Expected: 111 PNGs under `screenshots/` (gitignored).

- [ ] **Step 2: Compare against the figure**

Open `screenshots/1440x900-en/audit.png` beside `docs/design/admin-redesign/A5.png`. Check three things and write down what is true rather than what was intended: the subject column reads as sentences; the rows are 32px; and `screenshots/1440x900-de/audit.png` renders German sentences with the participle at the end. If the German column overflows, §13's rule applies — *the string wins and the rhythm gives* — so widen the column, do not shorten the German.

- [ ] **Step 3: Amend §9.4**

Add an amendment block after the phase-6 ones, covering: the full sentence and why it completes A5-4 rather than contradicting it; that 39 of 91 actions carry their own name in `meta` and why that is better than a join; that the join set is exactly what §10 forbids the event to hold; the `erased requester` reading and the fact that A5 does not draw it; that a NULL `actor_id` is **ambiguous between erased and never-identified by construction**, and the sentence does not claim otherwise; that the sentence is translated while the action name beside it is not, and why the two decisions do not conflict; which of A5's detail clauses are unreachable (`— contract ended`, `— consumer mailbox`) and that reaching them means widening `meta`; and that document names render as the slug rather than A5's translated title.

- [ ] **Step 4: Close the backlog entry**

Move `AUDIT-SUBJECT-UNREADABLE` out of `## Open`, following the shape `REDESIGN-MOCKUPS-MISSING` was closed in — **what landed, and what it settled**, not a changelog. Amend the `A6-7` note in `2026-09-11-admin-redesign-phase-6-findings.md`: it no longer "follows A5-1" in the sense of waiting for a mechanism — the mechanism exists — it is open because the rails fix one axis of the sentence by context and need their own arrangement.

- [ ] **Step 5: Commit**

```bash
git add docs/
git commit -m "docs(audit): amend §9.4 with the sentence's decisions; close AUDIT-SUBJECT-UNREADABLE"
```

---

## Self-review notes

- **Spec coverage.** §9.4's "the subject cell is the same defect unfixed and is the one thing keeping these rows off 32px" is Tasks 1–5; "needs a summary renderer across all 91 actions" is Task 2's exhaustive map plus its test. The backlog entry's two named hazards — exhaustiveness and the personal-data invariant — are Task 2 Step 1 and Task 4 respectively. Its third, erasure, is Task 3 Step 1's third test and Task 4's second.
- **No new migration, no new audit action, no new route.** If a task appears to need one, that is a finding to file, not to build.
- **The three numbers to beat are read off the output**, never off this document: `pnpm test:unit`, `pnpm test:integration`, `pnpm test:e2e`.
