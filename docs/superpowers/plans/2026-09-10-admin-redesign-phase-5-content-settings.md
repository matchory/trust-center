# Admin redesign — Phase 5, the content and settings screens — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the four screens an operator configures the deployment from — the audit log (A5), the document editor (A6), branding (A7) and API tokens (A8) — adopting per-column `ColumnDef`s where a table is involved, and giving each screen the one mechanism its mockup adds: a tone per action, a right rail, a live contrast readout, and the secret revealed where it is minted.

**Architecture:** Shared groundwork first, then one screen per task group, because three of the four screens need something that does not exist yet and two of them need the *same* thing. `DataTable` gains a density; the audit action vocabulary gets a tone map with its own badge, so 91 action names resolve through one exhaustive `Record` rather than a colour picked per call site; `$lib/contrast.ts` gives A7's readout a client-safe WCAG implementation, because the maths it needs today lives in a server module a component may not import. Then §4's liveness predicate is named once in SQL before A6's take-down count becomes its second caller — the duplication §4's own text warns about, arriving on schedule. The screens land in dependency order, and A8 is last because it is the only one that moves a route's action rather than its markup.

**Tech Stack:** SvelteKit (Svelte 5 runes, adapter-node), `@tanstack/svelte-table` 9.2.4, Tailwind v4 (`@theme inline`), `@lucide/svelte`, Drizzle + postgres-js, Vitest (node unit, Testcontainers integration), Playwright.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` — §12's phase 5, which is §9.4, §9.5, §9.6 and §9.7, plus §2.4 (the contrast helper), §5.2 (per-column column defs) and §5.3. **Seven decisions in this plan resolve gaps in that spec or correct it rather than following it**, and Task 9 writes them back; each is flagged **[amends spec]** where it appears. All seven were settled by the repository owner before the plan was written and are marked **[owner]**.

## Global Constraints

- **Existing `data-testid`s and accessible names are frozen** (spec §10). On the screens this phase rebuilds that means, verbatim: `audit-filters`, `audit-filter-action`, `audit-filter-actor`, `audit-filter-from`, `audit-filter-to`, `audit-filter-apply`, `audit-export`, `audit-export-cap`, `audit-action-{id}`, `audit-details-{id}`, `audit-older`, `audit-search`, `audit-no-matches`, `document-status`, `document-publish`, `document-archive`, `document-save`, `document-delete`, `document-group-{slug}`, `translation-title-{locale}`, `translation-summary-{locale}`, `translation-save`, `locale-tab-{locale}`, `file-input-{locale}`, `file-upload-{locale}`, `branding-organization-name`, `branding-primary-color`, `branding-logo`, `branding-save`, `branding-error`, `token-new`, `token-name`, `token-capability-{capability}`, `token-label-{key}`, `token-expires`, `token-create`, `token-created`, `token-value`, `token-done`, `error-token`, `token-name-{id}`, `token-state-{id}`, `token-revoke-{id}`, `token-search`, `tokens-empty`. New elements get new ids. **An element may move, and `token-value` moves to a different page; its id may not change.**
- **A fifth e2e spec needing an edit is a signal that a frozen id moved.** The spec files this plan edits deliberately are `tests/e2e/admin-audit.spec.ts`, `tests/e2e/admin-documents.spec.ts`, `tests/e2e/admin-upload.spec.ts` and the new `tests/e2e/admin-branding.spec.ts`. **`tests/e2e/api.spec.ts` must pass untouched** — it is the evidence A8's move kept its contract, and Task 8 is built so that it does.
- **Every new string lands in `messages/en.json` and `messages/de.json` together**, in the same commit, in each file's existing (sorted) order. German is formal (*Sie*), matching every existing entry. **Insert by hand next to the neighbouring key, not by a sorted-insert script**: `admin_locale_fields_missing` is a multi-line message object, and a naive "first key greater than mine" scan lands inside it (cost twenty minutes in phase 4).
- **Requester personal data never reaches `audit_event.meta` or `subject_id`** (CLAUDE.md, spec §10). This phase writes **no new audit event**. A6's history rail *reads* the log and must project what it renders rather than returning rows: `queryEvents` returns whole rows including `ip` and `ua`, and a load's return value is serialised to the browser whether a component reads it or not (precedent: `requests/[id]`'s own history, phase 4 Task 9).
- **A component may never import a server module.** This is the whole reason `$lib/contrast.ts` exists in Task 3.
- **Build page hrefs with `localizePath()`, never `resolve()`** — `hooks.ts`'s reroute strips the locale prefix, so `/de/admin/audit` is not a route id.
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- `noUncheckedIndexedAccess` is on: an indexed read is `T | undefined`. The repo asserts with `!` where a query guarantees the row.
- `db.execute` does **not** apply postgres-js's type parsers (`int8` → string, `timestamptz` → text). Everything this phase adds goes through the query builder.
- **A partial index's predicate and an `ORDER BY`'s nulls position must match the query character for character** (CLAUDE.md, learned in `drizzle/0033`). This phase adds no index, and Task 6 must not add one either — `documentGrantCount` is a per-document count, not an ordered read.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- **Before trusting an e2e result as evidence: `lsof -ti :4173 | xargs kill`.** `reuseExistingServer` is true locally, so a server left listening by an interrupted run serves a stale build and hands back a meaningless pass.
- e2e needs `pnpm dev:up` running, and its deployment has `LOCALES=de,en`. A6's stacked panes therefore render **two** panes, and a fixture needs a title in both locales to read as complete.
- **Integration tests share one database** and run with `fileParallelism: false`. Scope every cleanup to rows the file created; assert deltas where a count is deployment-wide. New integration tests run under `--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=N` — **and on more than one seed.** Phase 4 shipped a case that passed on seed 10 and failed on seed 33.
- Colour reaches a call site through a `--ui-` token or not at all (`tests/unit/admin-palette.test.ts`), `text-ink-faint` never carries information, and no primitive or page may carry an arbitrary font size (`tests/unit/type-scale.test.ts`). Under the retuned ladder `text-xs` means *micro-label*, not "small".
- **`tests/unit/theme-tokens.test.ts` and `tests/unit/branding-accent.test.ts` keep their own luminance implementations.** Task 3 does **not** dedupe them into `$lib/contrast.ts`, and this is not an oversight — both files say in their own comments that a contrast guarantee checked with the function that produced the colours is not checked at all. See Task 3's **[amends spec]**.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/lib/components/admin/DataTable.svelte` | Modify. A `density` prop, for A5's 32px rows. |
| `src/lib/admin/audit-tone.ts` | Create. The verb → tone map, exhaustive over the 31 verbs in `META_KEYS`, plus `auditTone(action)`. |
| `src/lib/components/admin/AuditActionBadge.svelte` | Create. An action name in its tone, with the glyph its tone dictates — the fourth of the console's state badges, following `GrantStateBadge`'s shape. |
| `tests/unit/audit-tone.test.ts` | Create. Every declared action resolves; no destructive verb reads neutral. |
| `src/routes/(admin)/admin/audit/+page.svelte` | Modify. A5: per-column cells, dense rows, the tone badge, Copy JSON and the immutability line. |
| `src/lib/contrast.ts` | Create. `relativeLuminance(hex)` and `contrastRatio(a, b)` — client-safe, for A7's readout. |
| `tests/unit/contrast.test.ts` | Create. Known WCAG pairs, and the symmetry the readout relies on. |
| `src/routes/(admin)/admin/settings/branding/+page.svelte` | Modify. A7: the live readout, Save/Discard, the last-saved line, "What this affects". |
| `src/routes/(admin)/admin/settings/branding/+page.server.ts` | Modify. Returns `updatedAt` for the last-saved line. |
| `src/lib/server/access/grants.ts` | Modify. `grantIsLive()` extracted as SQL, and `documentGrantCount`. |
| `src/lib/server/access/blocked.ts` | Modify. Becomes `grantIsLive()`'s first caller instead of spelling it out. |
| `tests/integration/document-grant-count.test.ts` | Create. What the take-down warning counts, and what it does not. |
| `src/lib/components/admin/LocaleTabs.svelte` | Modify. A `layout` prop: `tabs` (default, five call sites unchanged) or `stacked`. |
| `src/routes/(admin)/admin/documents/[id]/+page.server.ts` | Modify. A6: the history read and the live grant count. |
| `src/routes/(admin)/admin/documents/[id]/+page.svelte` | Modify. A6: the rail, stacked panes, the replace dropzone, the take-down block, one filled button. |
| `src/routes/(admin)/admin/tokens/+page.server.ts` | Modify. A8: gains the `mint` action. |
| `src/routes/(admin)/admin/tokens/+page.svelte` | Modify. A8: the reveal block above the table, and the table's own per-column cells (§5.2). |
| `src/routes/(admin)/admin/tokens/new/+page.server.ts` | Modify. A8: loses its action, keeps its load. |
| `src/routes/(admin)/admin/tokens/new/+page.svelte` | Modify. A8: posts to the list route, loses the reveal. |
| `messages/en.json`, `messages/de.json` | Modify. Eighteen new keys, plus `admin_token_created_hint` if A8's reveal did not already carry it. |
| `tests/e2e/admin-audit.spec.ts` | Modify. A5's tone badge and Copy JSON. |
| `tests/e2e/admin-documents.spec.ts` | Modify. A6's rail, stacked panes and take-down. |
| `tests/e2e/admin-branding.spec.ts` | Create. A7's readout and Discard. |
| `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` | Modify. The seven amendments (Task 9). |
| `docs/superpowers/backlog.md` | Modify. Files `AUDIT-NO-NEWER`; closes nothing. |

---

## Task 1: A table can be dense

§9.4 asks for **32px dense rows**. `DataTable`'s cells are `px-3 py-2.5`, which is the right density for a list of twenty grants and the wrong one for a hundred audit events. One prop, added here rather than inside A5's task because it is the shared funnel and sixteen call sites depend on its default not moving.

**Files:**
- Modify: `src/lib/components/admin/DataTable.svelte`
- Test: `tests/e2e/admin-audit.spec.ts` (the assertion lands in Task 2, which is the first caller; this task's evidence is `pnpm check` plus the existing suite staying green)

**Interfaces:**
- Produces: `DataTable`'s `density?: 'default' | 'dense'` prop, default `'default'`.

- [x] **Step 1: Add the prop**

In `src/lib/components/admin/DataTable.svelte`, add to the destructured props, after `rowClass`:

```svelte
		rowClass = () => '',
		density = 'default'
```

and to the type block, after `rowClass`'s entry:

```svelte
		/**
		 * Row height. `dense` is A5's 32px audit row (spec §9.4): a hundred
		 * immutable events read as a ledger, and 40px rows turn one screen of
		 * history into three.
		 *
		 * A prop rather than a class the caller passes, because the padding is on
		 * the `<td>` and a caller has no handle on those — and because two
		 * densities is the whole design, so a free-form class would invite a
		 * third that matches neither.
		 */
		density?: 'default' | 'dense';
```

- [x] **Step 2: Emit it**

Above the markup, after the `SORT_GLYPH` declaration:

```svelte
	// Static strings, because Tailwind cannot see a class assembled at runtime
	// (the same reason `HIDE_BELOW` is a lookup rather than a template).
	// `py-1.5` over a 20px `Badge` is the 32px A5 draws.
	const CELL_PADDING = { default: 'px-3 py-2.5', dense: 'px-3 py-1.5' };
```

and on the data row's `<td>`, replace `class="px-3 py-2.5 align-middle text-ink` with:

```svelte
						class="{CELL_PADDING[density]} align-middle text-ink
```

- [x] **Step 3: Verify nothing moved**

```sh
pnpm check
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: PASS. The default is unchanged, so every existing call site renders byte-identically — which is what this step is checking, since a density regression would show up as a layout change on fifteen screens nobody is looking at.

- [x] **Step 4: Commit**

```sh
npx prettier --write src/lib/components/admin/DataTable.svelte
git add src/lib/components/admin/DataTable.svelte
git commit -m "feat(admin): a table can be dense, for A5's ledger rows"
```

---

## Task 2: An action has a tone, and 91 of them resolve through one map

**[owner] [amends spec] §9.4 says "per-action colour coding" and names no scheme; the tone is decided by the action's verb.** `META_KEYS` declares 91 action names across 28 subject families and **31 distinct verbs** — so a hue per family needs 28 hues, which the token layer does not have and which would need a grouping nothing in the codebase defines. The verbs cluster instead: 23 `updated`, 15 `created`, 14 `deleted`, 7 `published`. Tone therefore answers *what happened*, which is also the question an auditor scanning a ledger is asking.

The glyph follows phase 4's rule — **tone decides the shape** — so the badge separates in monochrome as well as in colour, which is what `Badge`'s own comment requires of every pair of tones that could converge under deuteranopia.

**Files:**
- Create: `src/lib/admin/audit-tone.ts`
- Create: `src/lib/components/admin/AuditActionBadge.svelte`
- Create: `tests/unit/audit-tone.test.ts`
- Modify: `src/routes/(admin)/admin/audit/+page.svelte`, `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-audit.spec.ts`

**Interfaces:**
- Consumes: `DataTable`'s `density` (Task 1), `AdminColumn.cell` / `.sortValue`.
- Produces: `AUDIT_VERB_TONE: Record<AuditVerb, BadgeTone>`, `auditTone(action: string): BadgeTone`, `DESTRUCTIVE_VERBS: readonly AuditVerb[]`, and `AuditActionBadge` taking `{ action: string }`.

- [x] **Step 1: Write the failing unit test**

Create `tests/unit/audit-tone.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE, auditTone, DESTRUCTIVE_VERBS } from '../../src/lib/admin/audit-tone';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';

/** The verb is the last dot-separated segment: `access_request.info_requested`
 *  is `info_requested`, and `nda_template_version.retired` is `retired`. */
const verbOf = (action: string) => action.slice(action.lastIndexOf('.') + 1);

describe('the audit tone map', () => {
	it('knows the verb of every declared action', () => {
		// The exhaustiveness that matters, and it cannot be a compile error:
		// action names are strings in a `Record<string, …>`, so a new action with
		// a new verb type-checks fine and would silently render neutral. This is
		// what notices. It names the verb it did not know, so the fix is one line.
		const unknown = Object.keys(META_KEYS)
			.map(verbOf)
			.filter((verb) => !(verb in AUDIT_VERB_TONE));

		expect([...new Set(unknown)]).toEqual([]);
	});

	it('never reads a destructive verb as neutral', () => {
		// The one direction a mistake is expensive in. A routine `updated` shown
		// in danger is noise; a `purged` or a `revoked` shown in neutral is a
		// ledger that does not distinguish the rows an auditor came for.
		for (const verb of DESTRUCTIVE_VERBS) {
			expect(AUDIT_VERB_TONE[verb], verb).toBe('danger');
		}
	});

	it('reads the four representative outcomes', () => {
		expect(auditTone('access_request.approved')).toBe('ok');
		expect(auditTone('access_request.denied')).toBe('danger');
		expect(auditTone('document.updated')).toBe('neutral');
		expect(auditTone('audit_export.generated')).toBe('info');
	});

	it('falls back to neutral for an action it has never seen', () => {
		// Reachable from the *page*, not from a write: `recordEvent` refuses an
		// undeclared action, but the log is append-only and holds rows written by
		// every version that ever ran — including one whose action name a later
		// release stopped declaring. The ledger must render it, not crash on it.
		expect(auditTone('something.invented')).toBe('neutral');
		expect(auditTone('nodotsatall')).toBe('neutral');
	});
});
```

- [x] **Step 2: Run it and watch it fail**

```sh
pnpm test:unit tests/unit/audit-tone.test.ts
```

Expected: FAIL — `Cannot find module '../../src/lib/admin/audit-tone'`.

- [x] **Step 3: Write the map**

Create `src/lib/admin/audit-tone.ts`:

```ts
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
 * Here rather than in `$lib/server/**` because a component renders it, and a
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
	approved: 'ok',
	asserted: 'ok',
	confirmed: 'ok',
	created: 'ok',
	invited: 'ok',
	published: 'ok',
	recorded: 'ok',
	signed_in: 'ok',
	succeeded: 'ok',
	uploaded: 'ok',

	// Something was removed, refused, or failed. `archived` and `retired` are
	// here with the deletions on purpose: both take something out of service,
	// and A6 draws take-down as a danger block — one word, one tone, across two
	// screens.
	archived: 'danger',
	deleted: 'danger',
	denied: 'danger',
	disabled: 'danger',
	login_failed: 'danger',
	purged: 'danger',
	retired: 'danger',
	retracted: 'danger',
	revoked: 'danger',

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
	requested: 'neutral',
	sign_in_requested: 'neutral',
	signed_out: 'neutral',
	submitted: 'neutral',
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
```

- [x] **Step 4: Run the unit test and watch it pass**

```sh
pnpm test:unit tests/unit/audit-tone.test.ts
```

Expected: PASS, 4 cases.

- [x] **Step 5: Mutate, to prove the exhaustiveness case works**

Delete the `revoked: 'danger',` line and re-run. Expected: **two** failures — `knows the verb of every declared action` naming `revoked`, and `never reads a destructive verb as neutral`. Restore, re-run, expect PASS. A map this long is exactly the kind of thing that gets a line dropped in a merge, and a test that cannot notice is worse than none.

- [x] **Step 6: Write the badge**

Create `src/lib/components/admin/AuditActionBadge.svelte`:

```svelte
<script lang="ts">
	import { CircleCheck, Info, OctagonAlert } from '@lucide/svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import { auditTone, type BadgeTone } from '$lib/admin/audit-tone';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * An action name in its tone — the fourth of the console's state badges,
	 * following `GrantStateBadge`'s shape for the same reason it exists: the
	 * mapping lives in one place, so a screen cannot render a tone the others
	 * disagree with.
	 *
	 * The action name itself is **not translated**. It is a permanent
	 * identifier — `translationAction()` owns its spelling and the log can never
	 * be rewritten — so translating it would invent a vocabulary the audit log
	 * does not have, and an auditor comparing a screen against an exported CSV
	 * would be reading two different strings. `/admin/requesters/[id]` and
	 * phase 4's request-history rail render them raw for the same reason.
	 */
	let { action, ...rest }: { action: string } & HTMLAttributes<HTMLSpanElement> = $props();

	let tone = $derived(auditTone(action));

	/**
	 * Tone decides the shape (the rule `NOTICE-GLYPH-COLLISION` was narrowed to
	 * in phase 4), so the ledger separates in monochrome and under deuteranopia
	 * as well as in colour — which `Badge`'s own comment requires of any two
	 * tones that could converge.
	 *
	 * `neutral` gets nothing: it is the bulk of the table, and a glyph on every
	 * row is the same as a glyph on none.
	 */
	const GLYPH: Record<BadgeTone, Component | null> = {
		neutral: null,
		ok: CircleCheck,
		warn: null,
		danger: OctagonAlert,
		info: Info
	};
</script>

<Badge {tone} icon={GLYPH[tone]} {...rest}>{action}</Badge>
```

- [x] **Step 7: Write the failing e2e test**

Append to `tests/e2e/admin-audit.spec.ts`:

```ts
test('the ledger tones an action by what happened, and copies a record', async ({ page }) => {
	// §9.4. A staff sign-in is the one event every run of this spec produces, so
	// it is the row to assert on — `signInAsAdmin` wrote it a moment ago.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/audit?action=staff.login.succeeded');

	const row = page.locator('[data-testid^="audit-action-"]').first();
	// `staff.login.succeeded`, with a dot — the verb is `succeeded`, which is
	// what `auditTone` reads and why this row is `ok`. Its sibling
	// `staff.login_failed` uses an underscore and is a different verb entirely;
	// both are in `META_KEYS` and neither spelling is a typo.
	await expect(row).toHaveText('staff.login.succeeded');
	// The tone, read off `Badge`'s own attribute rather than off a class name:
	// a class is a styling detail and would make this a test of Tailwind.
	await expect(row).toHaveAttribute('data-tone', 'ok');

	// A5: *this record is immutable, copying it is the only action available.*
	const details = page.locator('[data-testid^="audit-details-"]').first();
	await details.locator('summary').click();
	await expect(details.getByTestId(/^audit-immutable-/)).toBeVisible();

	// The copy button is the page's only JavaScript and must degrade, so what is
	// asserted is that the JSON is selectable text either way.
	await expect(details.locator('pre')).toContainText('{');
});
```

Add `gotoAdmin` to that file's import from `../helpers/admin` if it is not already there.

- [x] **Step 8: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-audit.spec.ts --project=app -g 'tones an action'
```

Expected: FAIL — no `data-tone` attribute and no `audit-immutable-` element.

- [x] **Step 9: Give `Badge` the attribute the test reads**

In `src/lib/components/ui/Badge.svelte`, add `data-tone={tone}` to the rendered `<span>`, before `{...rest}`:

```svelte
<span data-tone={tone} {...rest} class={classes}>
```

Before `{...rest}`, so a caller can still override it — the same ordering rule `Input.svelte` records for `class`. And add to the props' doc comment block, above `tone`:

```svelte
	/**
	 * The tone is emitted as `data-tone` as well as applied as classes, so a
	 * test can assert *which* reading a badge is showing without asserting a
	 * Tailwind class name — the same reason `Button` emits `data-variant`, which
	 * is what §11's one-filled-button walk reads.
	 */
```

- [x] **Step 10: Rebuild the audit table**

In `src/routes/(admin)/admin/audit/+page.svelte`, delete the `columns` `$derived` block and the whole `{#snippet cell(row, key)}` block, and replace them with per-column snippets (spec §5.2). The imports gain:

```svelte
	import AuditActionBadge from '$lib/components/admin/AuditActionBadge.svelte';
```

Add these snippets between the `</form>` that closes the filter panel and the `<DataTable>` call:

```svelte
{#snippet atCell(row: Row)}
	<span class="whitespace-nowrap">{formatDateTime(row.at, data.locale)}</span>
{/snippet}

{#snippet actionCell(row: Row)}
	<AuditActionBadge action={row.action} data-testid="audit-action-{row.id}" />
{/snippet}

{#snippet actorCell(row: Row)}
	<span>{row.actorType}</span>
	{#if row.actorId}<span class="ml-1 block text-sm text-ink-muted">{row.actorId}</span>{/if}
{/snippet}

{#snippet subjectCell(row: Row)}
	{#if row.subjectType}
		<span>{row.subjectType}</span>
		{#if row.subjectId}<span class="ml-1 block text-sm text-ink-muted">{row.subjectId}</span>{/if}
	{:else}—{/if}
{/snippet}

{#snippet ipCell(row: Row)}{row.ip ?? '—'}{/snippet}

{#snippet detailsCell(row: Row)}
	<details data-testid="audit-details-{row.id}">
		<summary class="cursor-pointer text-ink-muted">{m.admin_audit_details()}</summary>
		<!-- `text-sm`, not `text-xs`: under the retuned ladder `xs` is a 10px
		     micro-label, and everything under this `<summary>` is content — the
		     meta JSON, the user agent, the request id. -->
		<dl class="mt-2 space-y-2 text-sm">
			<div>
				<dt class="text-ink-muted">{m.admin_audit_meta()}</dt>
				<dd>
					<pre class="mt-1 overflow-x-auto rounded bg-panel-muted p-2">{row.meta
							? JSON.stringify(row.meta, null, 2)
							: '—'}</pre>
				</dd>
			</div>
			<div>
				<dt class="text-ink-muted">{m.admin_audit_ua()}</dt>
				<dd class="break-all">{row.ua ?? '—'}</dd>
			</div>
			<div>
				<dt class="text-ink-muted">{m.admin_audit_request_id()}</dt>
				<dd class="break-all">{row.requestId ?? '—'}</dd>
			</div>
		</dl>

		<!-- A5: *this record is immutable, copying it is the only action
		     available.* The sentence is not decoration — it is why there is no
		     edit control here, and drizzle/0003 and 0004 are what make it true. -->
		<p data-testid="audit-immutable-{row.id}" class="mt-3 text-sm text-ink-muted">
			{m.admin_audit_immutable()}
		</p>

		<!-- The page's only JavaScript. With none, the `<pre>` above is still
		     selectable text, which is why this is a button beside the record
		     rather than a replacement for showing it. -->
		<Button size="sm" variant="ghost" data-testid="audit-copy-{row.id}" onclick={() => copy(row)}>
			{copied === row.id ? m.admin_audit_copied() : m.admin_audit_copy()}
		</Button>
	</details>
{/snippet}
```

In the `<script>`, add the row type, the copy state and the handler:

```svelte
	// The row type comes from the load through `$types`, never from
	// `$lib/server/**`: a component may not import a server module.
	type Row = PageData['events'][number];

	// Which row's button last said "Copied" — an id rather than a boolean,
	// because there are a hundred buttons and one piece of state.
	let copied: string | null = $state(null);

	async function copy(row: Row) {
		// The whole record, as JSON, because A5's line is about *this record*
		// rather than about its meta blob — an auditor pasting into a ticket
		// needs the seq and the actor with it.
		await navigator.clipboard.writeText(JSON.stringify(row, null, 2));
		copied = row.id;
	}
```

and change the import of `PageProps` to also bring `PageData`:

```svelte
	import type { PageData, PageProps } from './$types';
```

Then the `DataTable` call becomes:

```svelte
<DataTable
	rows={data.events}
	testIdPrefix="audit"
	density="dense"
	searchText={(row) =>
		[row.action, row.actorType, row.actorId, row.subjectType, row.subjectId, row.ip]
			.filter(Boolean)
			.join(' ')}
	columns={[
		{ key: 'at', header: m.admin_audit_time(), cell: atCell, sortValue: (row) => row.at.getTime() },
		{ key: 'action', header: m.admin_audit_action(), cell: actionCell, sortValue: (row) => row.action },
		{ key: 'actor', header: m.admin_audit_actor(), cell: actorCell, sortValue: (row) => row.actorType },
		{ key: 'subject', header: m.admin_audit_subject(), cell: subjectCell },
		{ key: 'ip', header: m.admin_audit_ip(), hideBelow: 'md', cell: ipCell },
		{ key: 'details', header: m.admin_audit_details(), cell: detailsCell }
	]}
/>
```

**Sorting here is within the page, and that is the honest reading of it.** The log is keyset-paginated on `seq`, so a header click reorders the hundred rows on screen and not the table — which is what `manualPagination` means (spec §5.1) and why `at` sorts on `getTime()` rather than on the string. Do **not** be tempted to wire the header into the query string; that is a server-sort feature and `queryEvents` orders by `seq` for a reason.

- [x] **Step 11: Add the three new strings**

`messages/en.json`, each beside its `admin_audit_*` neighbours:

```json
	"admin_audit_copied": "Copied",
	"admin_audit_copy": "Copy JSON",
	"admin_audit_immutable": "This record is immutable. Copying it is the only action available.",
```

`messages/de.json`:

```json
	"admin_audit_copied": "Kopiert",
	"admin_audit_copy": "JSON kopieren",
	"admin_audit_immutable": "Dieser Eintrag ist unveränderlich. Ihn zu kopieren ist die einzige verfügbare Aktion.",
```

- [x] **Step 12: Run everything and watch it pass**

```sh
pnpm check
pnpm test:unit tests/unit/audit-tone.test.ts tests/unit/type-scale.test.ts tests/unit/admin-palette.test.ts
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-audit.spec.ts tests/e2e/analytics.spec.ts tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: all PASS. `analytics.spec.ts` drives the audit export from this page and is what says the filter form still works; `admin-primitives.spec.ts` includes the filtered-empty case, which reads `audit-no-matches`.

- [x] **Step 13: Commit**

```sh
npx prettier --write src/lib/admin/audit-tone.ts src/lib/components/admin/AuditActionBadge.svelte src/lib/components/ui/Badge.svelte "src/routes/(admin)/admin/audit/+page.svelte" tests/unit/audit-tone.test.ts messages/en.json messages/de.json tests/e2e/admin-audit.spec.ts
git add -A
git commit -m "feat(admin): A5 — a tone per verb, dense rows, and a record you can copy"
```

---

## Task 3: WCAG contrast, where a component can reach it

**[owner] [amends spec] §2.4's "one implementation, three callers" is wrong, and the two test copies stay.** The sentence describes a dedupe that must not happen: `tests/unit/theme-tokens.test.ts` and `tests/unit/branding-accent.test.ts` each carry their own luminance implementation, and each says in its own comment why — *`branding.ts` derives the ramp from its own luminance arithmetic, so a contrast guarantee checked with that same function is not checked at all; a sign error would cancel out and the suite would stay green.* Importing the shared module into those tests would delete the independence that makes them evidence.

What is genuinely needed is one **client-safe** implementation, because A7's readout runs as the operator drags a colour picker and a component may never import `$lib/server/**`. `branding.ts` keeps its own linear-space arithmetic: it works in linear sRGB on `[number, number, number]` because the ramp derivation needs closed-form luminance scaling, which is a different domain from "what is the ratio between these two hexes".

So: two implementations in production, for two different jobs, and two more in the tests, on purpose. Three of the four are load-bearing and the fourth is the one this task adds.

**Files:**
- Create: `src/lib/contrast.ts`
- Create: `tests/unit/contrast.test.ts`

**Interfaces:**
- Produces: `relativeLuminance(hex: string): number`, `contrastRatio(a: string, b: string): number`, `WCAG_AA_TEXT = 4.5`, `WCAG_AA_LARGE = 3`.

- [x] **Step 1: Write the failing test**

Create `tests/unit/contrast.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { contrastRatio, relativeLuminance, WCAG_AA_TEXT } from '../../src/lib/contrast';

describe('WCAG contrast', () => {
	it('reads the two ends of the scale', () => {
		// The only two ratios in WCAG 2.1 that are exact, which is what makes
		// them the test: 21:1 for black on white, 1:1 for anything on itself.
		expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
		expect(contrastRatio('#4a5568', '#4a5568')).toBeCloseTo(1, 5);
	});

	it('does not care which colour is named first', () => {
		// The readout puts the operator's colour first and the surface second,
		// and an operator who picks a colour lighter than the surface must not
		// get a ratio below 1 — which is what an unordered division returns.
		expect(contrastRatio('#ffffff', '#767676')).toBeCloseTo(
			contrastRatio('#767676', '#ffffff'),
			10
		);
	});

	it('agrees with the published value for a known AA boundary pair', () => {
		// #767676 on white is the canonical "just passes AA text" grey — 4.54:1.
		// A value computed with the sRGB transfer function omitted comes out near
		// 3.5, so this case is what catches a linearisation mistake.
		expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
		expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
	});

	it('accepts a hex with or without its hash, in either case', () => {
		// The readout reads an `<input type="color">`, which always yields
		// lowercase `#rrggbb` — but the stored branding value is operator data
		// that has been through a Zod parse, and being strict about a leading
		// hash here would mean a second normalisation at the call site.
		expect(relativeLuminance('#FFFFFF')).toBeCloseTo(relativeLuminance('ffffff'), 10);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

```sh
pnpm test:unit tests/unit/contrast.test.ts
```

Expected: FAIL — `Cannot find module '../../src/lib/contrast'`.

- [x] **Step 3: Write the module**

Create `src/lib/contrast.ts`:

```ts
/**
 * WCAG 2.1 relative luminance and contrast ratio, for a *component*.
 *
 * A7's readout updates as the operator drags a colour picker (spec §9.6), so
 * the maths has to run in the browser — and `$lib/server/content/branding.ts`,
 * which already has luminance arithmetic, may never be imported by a component.
 * That module also works in a different domain: linear-light sRGB triples,
 * because deriving the accent ramp needs closed-form luminance *scaling*. This
 * one answers a different question — the ratio between two hexes — and both are
 * worth having.
 *
 * The two unit tests that assert the token ramp's contrast deliberately do
 * **not** import this: a guarantee checked with the function that produced the
 * colours is not checked at all. Each says so in its own comment. Do not
 * "deduplicate" them into this file.
 *
 * Written out rather than taken from a package, for the reason
 * `theme-tokens.test.ts` gives: it is nine lines, and a colour-contrast
 * dependency in a security product's tree is a poor trade for nine lines.
 */

/** WCAG 2.1 AA, normal text. */
export const WCAG_AA_TEXT = 4.5;

/** WCAG 2.1 AA, large text — and 1.4.11's threshold for a UI component
 *  boundary, which is what the focus ring is measured against. */
export const WCAG_AA_LARGE = 3;

/**
 * A six-digit hex, with or without its hash and in either case.
 *
 * Lenient on purpose: an `<input type="color">` always yields lowercase
 * `#rrggbb`, but the stored branding value is operator data, and being strict
 * here would only move a normalisation to the call site. A malformed value
 * yields `NaN`, which renders as a dash rather than as a wrong number — the
 * readout's own job, not this function's.
 */
export function relativeLuminance(hex: string): number {
	const digits = hex.replace('#', '');
	const channels = [0, 2, 4].map((offset) => {
		const srgb = Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});

	return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/**
 * The ratio between two colours, always ≥ 1.
 *
 * Ordered by luminance rather than by argument, because the caller does not
 * know which of an operator's colour and a surface is lighter — and an
 * unordered division returns a number below 1 for half the inputs, which reads
 * as a catastrophic failure rather than as an argument order.
 */
export function contrastRatio(a: string, b: string): number {
	const [low, high] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => x - y);
	return (high! + 0.05) / (low! + 0.05);
}
```

- [x] **Step 4: Run it and watch it pass**

```sh
pnpm test:unit tests/unit/contrast.test.ts
```

Expected: PASS, 4 cases.

- [x] **Step 5: Mutate, to prove the linearisation case works**

Temporarily replace the channel expression with the bare `srgb` (dropping the transfer function), and re-run. Expected: FAIL on the `#767676` case with **2.048** rather than 4.54, and on the 21:1 case. (2.048 is the arithmetic: with the transfer function dropped, luminance collapses to the flat channel average, 118/255 = 0.4627, and (1 + 0.05) / (0.4627 + 0.05) = 2.048.) Restore, re-run, expect PASS. This is the mistake the case exists for: a contrast function that skips linearisation looks plausible everywhere and is wrong everywhere.

- [x] **Step 6: Commit**

```sh
npx prettier --write src/lib/contrast.ts tests/unit/contrast.test.ts
git add src/lib/contrast.ts tests/unit/contrast.test.ts
git commit -m "feat(admin): WCAG contrast a component can import, for A7's readout"
```

---

## Task 4: A7 — the readout, Save/Discard, and what it affects

§9.6: *the live contrast readout is the only new mechanism.* Plus Save/Discard with a last-saved line, and "What this affects" as static copy — including its load-bearing line, **not this console**, which is true precisely because the console's accent is a `--ui-` token and the operator's is `--tc-`.

**[amends spec] Discard is a link, not a button.** The form is a plain POST with no client state to reset, so "discard" is *reload this page* — an anchor to the branding URL, which needs no JavaScript and cannot get out of step with the server's idea of what is saved. A `type="reset"` button would restore the browser's initial values, which after a failed submit are the *rejected* ones.

**Files:**
- Modify: `src/routes/(admin)/admin/settings/branding/+page.server.ts`, `+page.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-branding.spec.ts` (create)

**Interfaces:**
- Consumes: `contrastRatio`, `WCAG_AA_TEXT` (Task 3).
- Produces: the load additionally returns `updatedAt: Date | null`.

- [x] **Step 1: Write the failing test**

Create `tests/e2e/admin-branding.spec.ts`:

```ts
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the contrast readout answers as the operator picks a colour', async ({ page }) => {
	// §9.6's one new mechanism, and §2.4's reason for it: an operator choosing a
	// brand colour cannot see that it fails on their own portal until somebody
	// with low vision cannot read it.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const readout = page.getByTestId('branding-contrast');
	await expect(readout).toBeVisible();

	// Near-black on the default light surface passes comfortably.
	await page.getByTestId('branding-primary-color').fill('#111111');
	await expect(readout).toHaveAttribute('data-passes', 'true');
	await expect(readout).toContainText(':1');

	// A pale yellow cannot carry text on white, and the readout has to say so
	// rather than showing a number nobody reads.
	await page.getByTestId('branding-primary-color').fill('#ffee88');
	await expect(readout).toHaveAttribute('data-passes', 'false');
});

test('discard returns the form to what is saved', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const name = page.getByTestId('branding-organization-name');
	const saved = await name.inputValue();
	await name.fill('Discarded GmbH');

	await page.getByTestId('branding-discard').click();

	// A navigation, not a client-side reset: what comes back is the server's
	// answer, which is the only thing that can be trusted to be what is saved.
	await expect(page.getByTestId('branding-organization-name')).toHaveValue(saved);
});

test('the page says what branding does not affect', async ({ page }) => {
	// The load-bearing half of §9.6's static copy. It is true only while the
	// console's accent is a `--ui-` token and the operator's is `--tc-`, which
	// `tests/unit/theme-tokens.test.ts` is what actually enforces.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await expect(page.getByTestId('branding-affects')).toContainText('Konsole');
});
```

- [x] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-branding.spec.ts --project=app
```

Expected: FAIL on all three — no readout, no discard link, no "what this affects" block.

- [x] **Step 3: Return the last-saved time**

`getBranding` returns the parsed branding and not the row's `updatedAt`. Read the timestamp in the load rather than widening `getBranding`: this page is the only caller that wants it, and `getBranding` is on the public portal's render path. `BRANDING_SETTING_KEY` is already exported from `branding.ts` and `setting.updatedAt` already exists (`db/schema/setting.ts:6`), so neither needs adding.

In `src/routes/(admin)/admin/settings/branding/+page.server.ts`, replace the load:

```ts
export const load: PageServerLoad = async () => {
	const db = getDb();

	const [branding, row] = await Promise.all([
		getBranding(db),
		db
			.select({ updatedAt: setting.updatedAt })
			.from(setting)
			.where(eq(setting.key, BRANDING_SETTING_KEY))
			.limit(1)
	]);

	// A7's last-saved line. Null before anything was ever saved, which is a real
	// state on a fresh deployment and reads as "never" rather than as an epoch.
	return { branding, updatedAt: row[0]?.updatedAt ?? null };
};
```

and add to the imports — `BRANDING_SETTING_KEY` joins the existing `$lib/server/content/branding` import rather than the string being written here, because a settings key spelled twice is a settings row nobody can find:

```ts
import { eq } from 'drizzle-orm';
import { BRANDING_SETTING_KEY } from '$lib/server/content/branding';
import { setting } from '$lib/server/db/schema';
```

- [x] **Step 4: Build the readout and the rail copy**

In `src/routes/(admin)/admin/settings/branding/+page.svelte`, add to the imports:

```svelte
	import Notice from '$lib/components/ui/Notice.svelte';
	import { contrastRatio, WCAG_AA_TEXT } from '$lib/contrast';
	import { formatDateTime } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
```

and in the `<script>`, after `let { data, form }`:

```svelte
	/**
	 * The two colours the readout is about, held as local state because it
	 * updates as the operator drags the picker — before anything is saved and
	 * without a round trip. Seeded from the saved values; `data` is the fallback
	 * on a fresh load, not a source these track.
	 */
	// svelte-ignore state_referenced_locally
	let primary = $state(data.branding.primaryColor);
	// svelte-ignore state_referenced_locally
	let surface = $state(data.branding.surfaceColor);

	// The operator's brand colour as *text on their own portal's surface*, which
	// is the pair §2.4 measures and the pair a reader actually has to resolve.
	// Not against the console: this page changes nothing here (see the copy
	// below).
	let ratio = $derived(contrastRatio(primary, surface));
	let passes = $derived(ratio >= WCAG_AA_TEXT);
```

Replace the primary and surface colour `Field`s with ones that bind:

```svelte
			<Field label={m.admin_color_primary()}>
				<input
					type="color"
					data-testid="branding-primary-color"
					name="primaryColor"
					bind:value={primary}
					class="h-9 w-16 rounded border border-line"
				/>
			</Field>

			<Field label={m.admin_color_surface()}>
				<input
					type="color"
					data-testid="branding-surface-color"
					name="surfaceColor"
					bind:value={surface}
					class="h-9 w-16 rounded border border-line"
				/>
			</Field>
```

and directly beneath them, the readout:

```svelte
			<!-- §9.6's one new mechanism. `data-passes` carries the verdict for the
			     suite, because the number alone cannot be asserted stably — it moves
			     with the picker — and the verdict is what the operator is being told.
			     With no JavaScript this renders the saved pair's ratio, which is
			     still true, just not live. -->
			<p
				data-testid="branding-contrast"
				data-passes={passes}
				class="text-sm {passes ? 'text-ink-muted' : 'text-danger'}"
			>
				{m.admin_branding_contrast({ ratio: ratio.toFixed(2) })}
				{#if !passes}
					· {m.admin_branding_contrast_fails({ target: WCAG_AA_TEXT.toFixed(1) })}
				{/if}
			</p>
```

Replace the save button with Save, Discard and the last-saved line:

```svelte
			<div class="flex flex-wrap items-center gap-3">
				<Button variant="primary" data-testid="branding-save">
					{m.admin_save()}
				</Button>

				<!-- A link, not a `type="reset"`: there is no client state to roll
				     back, so discarding *is* re-reading the server — and after a
				     failed submit a reset would restore the rejected values, which is
				     the opposite of what the word means. -->
				<a
					href={localizePath('/admin/settings/branding', data.locale)}
					data-testid="branding-discard"
					class="text-sm underline underline-offset-4"
				>
					{m.admin_discard()}
				</a>

				<span class="text-sm text-ink-muted" data-testid="branding-saved-at">
					{data.updatedAt
						? m.admin_last_saved({ at: formatDateTime(data.updatedAt, data.locale) })
						: m.admin_never_saved()}
				</span>
			</div>
```

And after the `</form>`, the static copy:

```svelte
<div class="mt-8 max-w-prose">
	<Notice tone="info" title={m.admin_branding_affects_title()} data-testid="branding-affects">
		<!-- Static copy, and the second sentence is the load-bearing one: it is
		     true because the console's accent is a `--ui-` token and the
		     operator's is `--tc-`, and `tests/unit/theme-tokens.test.ts` (which
		     forbids `--tc-` in app.css) is what keeps it true. If that boundary
		     ever moves, this sentence becomes a lie on a compliance product's
		     settings screen. -->
		{m.admin_branding_affects_body()}
	</Notice>
</div>
```

- [x] **Step 5: Add the seven new strings**

`messages/en.json`:

```json
	"admin_branding_affects_body": "Your colours, logo and links appear on the public trust portal and on the documents it hands out. They do not affect this console — the admin area has its own theme, which each operator sets from the top bar.",
	"admin_branding_affects_title": "What this affects",
	"admin_branding_contrast": "Contrast against your surface colour: {ratio}:1",
	"admin_branding_contrast_fails": "below the {target}:1 that body text needs, so visitors may not be able to read it",
	"admin_discard": "Discard",
	"admin_last_saved": "Last saved {at}",
	"admin_never_saved": "Never saved",
```

`messages/de.json`:

```json
	"admin_branding_affects_body": "Ihre Farben, Ihr Logo und Ihre Links erscheinen im öffentlichen Trust-Portal und auf den Dokumenten, die es herausgibt. Auf diese Konsole haben sie keinen Einfluss — der Administrationsbereich hat ein eigenes Design, das jede Person selbst in der Kopfzeile einstellt.",
	"admin_branding_affects_title": "Was davon betroffen ist",
	"admin_branding_contrast": "Kontrast gegen Ihre Flächenfarbe: {ratio}:1",
	"admin_branding_contrast_fails": "unter den {target}:1, die Fließtext benötigt — Besucher können ihn möglicherweise nicht lesen",
	"admin_discard": "Verwerfen",
	"admin_last_saved": "Zuletzt gespeichert {at}",
	"admin_never_saved": "Noch nie gespeichert",
```

- [x] **Step 6: Run the tests and watch them pass**

```sh
pnpm check
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-branding.spec.ts tests/e2e/admin-theme.spec.ts tests/e2e/portal.spec.ts --project=app
```

Expected: all PASS. `admin-theme.spec.ts` is what says the console's own theme control still works — the thing the copy above claims branding does not touch — and `portal.spec.ts` is what says the branding still reaches the portal.

- [x] **Step 7: Mutate, to prove the readout's verdict can fail**

Temporarily hard-code `let passes = $derived(true)` and re-run:

```sh
pnpm test:e2e tests/e2e/admin-branding.spec.ts --project=app -g 'contrast readout'
```

Expected: FAIL on the pale-yellow case, `data-passes` reading `true` where `false` was expected. Restore, re-run, expect PASS.

- [x] **Step 8: Commit**

```sh
npx prettier --write "src/routes/(admin)/admin/settings/branding/+page.server.ts" "src/routes/(admin)/admin/settings/branding/+page.svelte" messages/en.json messages/de.json tests/e2e/admin-branding.spec.ts
git add -A
git commit -m "feat(admin): A7 — a live contrast readout, Discard, and what branding does not touch"
```

---

## Task 5: §4's liveness gets a name before it gets a second copy

§4: *If a fourth surface reads this and filters liveness itself, the two will disagree in the direction that is cheaper to compute.* Phase 4 wrote §4's liveness as SQL inside `blockedGrants`. Task 6 needs the same predicate for A6's take-down count. So it gets extracted **now**, before there are two of them — which is the whole content of §4's warning and the reason this is its own task rather than a step inside the next one.

Note what it is **not**: `grantConfersDocument()` already exists in `grants.ts` and is stricter — it requires `expires_at > now()`, which excludes an inert grant waiting on an acceptance. That is correct for *"can this be downloaded right now"* and wrong for *"who would lose access if this document went away"*, because an inert grant's holder is exactly somebody who would.

**Files:**
- Modify: `src/lib/server/access/grants.ts`
- Modify: `src/lib/server/access/blocked.ts`
- Test: `tests/integration/blocked-grants.test.ts` (existing cases are the evidence; no new case)

**Interfaces:**
- Produces: `grantIsLive(now: Date): SQL` exported from `$lib/server/access/grants`.

- [x] **Step 1: Extract the predicate**

In `src/lib/server/access/grants.ts`, add above `grantConfersDocument`:

```ts
/**
 * §4's **live**: a grant that still confers access, or still could.
 *
 * Not revoked, and either still running or still inside the window to accept —
 * `grantState`'s two live readings (`active` and `pending_acceptance`),
 * expressed as SQL.
 *
 * Named here because §4 says what happens otherwise: *if a fourth surface
 * reads this and filters liveness itself, the two will disagree in the
 * direction that is cheaper to compute.* Phase 4 wrote it inline in
 * `blockedGrants`; phase 5's take-down count is the second caller, and two
 * copies of a liveness rule is one copy that stops being maintained.
 *
 * Deliberately **not** `grantConfersDocument()` below, which is stricter: that
 * one requires `expires_at > now()` and so excludes an inert grant waiting on
 * an acceptance. Right for "can this be downloaded right now", wrong for "who
 * would lose access", because an inert grant's holder is precisely somebody
 * who would.
 */
export function grantIsLive(now: Date): SQL {
	return and(
		isNull(accessGrant.revokedAt),
		or(
			gt(accessGrant.expiresAt, now),
			and(isNull(accessGrant.expiresAt), gt(accessGrant.acceptanceDueAt, now))
		)
	)!;
}
```

`SQL`, `and`, `or`, `gt` and `isNull` are already imported in that file — check the import line and add only what is missing.

- [x] **Step 2: Make `blockedGrants` its first caller**

In `src/lib/server/access/blocked.ts`, replace the inline predicate. The `.where(...)` becomes:

```ts
			.where(
				and(
					eq(accessGrantNda.disposition, 'required'),
					// **Live**, which §4's first sentence says and this query did not
					// until phase 4. Now `grantIsLive`'s first caller rather than its
					// own copy: A6's take-down count is the second, and §4 is explicit
					// about what two copies of this become.
					grantIsLive(now)
				)
			),
```

and the imports become:

```ts
import { and, eq } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessGrant, accessGrantNda } from '../db/schema';
import { grantIsLive } from './grants';
```

Keep the `innerJoin(accessGrant, …)` — the predicate names `accessGrant`'s columns, so the join is what makes it resolvable.

- [x] **Step 3: Check for an import cycle**

`blocked.ts` now imports `grants.ts`. Confirm `grants.ts` does not import `blocked.ts`:

```sh
grep -n "from './blocked'" src/lib/server/access/grants.ts
```

Expected: no output. If there is any, stop — the extraction belongs in a third module rather than in `grants.ts`, and that is a decision to raise rather than to work around.

- [x] **Step 4: Run the tests and watch them pass**

```sh
pnpm check
pnpm test:integration tests/integration/blocked-grants.test.ts tests/integration/overview.test.ts
```

Expected: PASS. The four existing cases in `blocked-grants.test.ts` — including phase 4's revoked and lapsed cases — are the evidence the extraction changed nothing, which is the only claim this task makes.

- [x] **Step 5: Mutate, to prove the extraction is load-bearing**

Temporarily change `grantIsLive` to `return isNull(accessGrant.revokedAt)!;` (dropping the expiry half) and re-run. Expected: FAIL on `stops reporting a grant whose acceptance deadline has passed`. Restore, re-run, expect PASS. Without this check, a refactor that quietly weakened the predicate would ship green.

- [x] **Step 6: Commit**

```sh
npx prettier --write src/lib/server/access/grants.ts src/lib/server/access/blocked.ts
git add src/lib/server/access/grants.ts src/lib/server/access/blocked.ts
git commit -m "refactor(admin): §4's liveness is one predicate, before it becomes two"
```

---

## Task 6: How many people would lose this document

**[owner] [amends spec] A6's take-down confirmation counts §4-live grants.** §9.5 says the confirm checkbox *names how many active grants reference the document* and does not define active. It means §4's live: not revoked, and either running or still inside the acceptance window — the reading phase 4 pinned down and Task 5 named. An inert grant's holder has accepted nothing yet and would still lose the document, so counting them is the honest warning; an expired grant's holder has already lost it, so counting them would overstate the damage.

**Files:**
- Modify: `src/lib/server/access/grants.ts`
- Create: `tests/integration/document-grant-count.test.ts`

**Interfaces:**
- Consumes: `grantIsLive` (Task 5), `grantCoversDocument` (private, already in that file).
- Produces: `documentGrantCount(db, documentId, now?): Promise<number>`.

- [x] **Step 1: Write the failing test**

Create `tests/integration/document-grant-count.test.ts`:

```ts
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { documentGrantCount } from '../../src/lib/server/access/grants';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessGrantDocument } from '../../src/lib/server/db/schema';
import { seedDocument, seedGrant, seedRequester, SeededRows } from '../setup/fixtures';

/**
 * What A6's take-down warning counts. The number goes next to a confirm
 * checkbox on a destructive action, so it being wrong in either direction is a
 * real cost: too low and an operator takes down a document people are relying
 * on, too high and they refuse a take-down that would have cost nothing.
 *
 * Every case scopes its own rows and asserts an exact count for *its* document,
 * so the suite's shared database cannot move the answer.
 */
let db: Db;
let close: () => Promise<void>;

const seeded = new SeededRows();

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

afterAll(async () => {
	await seeded.cleanUp(db);
	await close();
});

/** A grant naming this document explicitly, so coverage is not the variable. */
async function grantFor(documentId: string, fields: Parameters<typeof seedGrant>[1]) {
	const requesterId = await seedRequester(db, {
		email: `count-${randomUUID()}@count.example`
	});
	seeded.requesters.push(requesterId);

	const grantId = await seedGrant(db, { ...fields, requesterId });
	seeded.grants.push(grantId);

	await db.insert(accessGrantDocument).values({ grantId, documentId });
	return grantId;
}

it('counts a running grant that names the document', async () => {
	const documentId = await seedDocument(db, seeded);

	expect(await documentGrantCount(db, documentId)).toBe(0);

	await grantFor(documentId, { expiresAt: new Date(Date.now() + 86_400_000) });

	expect(await documentGrantCount(db, documentId)).toBe(1);
});

it('counts an inert grant, because its holder has not lost anything yet', async () => {
	// §4-live includes `pending_acceptance`: nobody has accepted, the clock is
	// running, and taking the document away would take away what they were
	// invited to. This is the case that separates §4's reading from
	// `grantConfersDocument`, which would score it zero.
	const documentId = await seedDocument(db, seeded);
	await grantFor(documentId, {
		expiresAt: null,
		acceptanceDueAt: new Date(Date.now() + 86_400_000)
	});

	expect(await documentGrantCount(db, documentId)).toBe(1);
});

it('does not count a revoked, an expired or a lapsed grant', async () => {
	// All three have already stopped conferring the document, so counting them
	// would tell an operator that a take-down costs more than it does.
	const documentId = await seedDocument(db, seeded);

	const revoked = await grantFor(documentId, { expiresAt: new Date(Date.now() + 86_400_000) });
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, revoked));

	await grantFor(documentId, { expiresAt: new Date(Date.now() - 86_400_000) });
	await grantFor(documentId, {
		expiresAt: null,
		acceptanceDueAt: new Date(Date.now() - 86_400_000)
	});

	expect(await documentGrantCount(db, documentId)).toBe(0);
});

it('does not count a live grant that covers a different document', async () => {
	const mine = await seedDocument(db, seeded);
	const theirs = await seedDocument(db, seeded);
	await grantFor(theirs, { expiresAt: new Date(Date.now() + 86_400_000) });

	expect(await documentGrantCount(db, mine)).toBe(0);
});
```

**Before writing this, check the fixture helpers exist with these signatures:**

```sh
grep -n "export async function seedDocument\|export async function seedGrant\|export async function seedRequester\|export class SeededRows" -A 8 tests/setup/fixtures.ts
```

If `seedDocument` or `seedGrant` does not exist or takes a different shape, adapt the calls to what is there rather than adding a fixture — `seedInertGrant` and `seedGrantRequiringAgreement` are the two grant fixtures phase 4 used, and one of them plus a direct `db.insert(accessGrant)` covers every case above. Do not add a fixture helper for a single file.

- [x] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/document-grant-count.test.ts
```

Expected: FAIL — `documentGrantCount is not a function`.

- [x] **Step 3: Write the count**

In `src/lib/server/access/grants.ts`, after `grantConfersDocument`:

```ts
/**
 * How many live grants would lose this document if it went away — the number
 * A6 puts next to the take-down confirmation (spec §9.5).
 *
 * Coverage is `grantCoversDocument()`, so an explicit document, a granted tier
 * and a granted group all count: an operator asking "who is relying on this"
 * does not care which of the three routes conferred it, and a count that only
 * saw explicit rows would read zero for a document every tier-scoped grant
 * covers.
 *
 * Liveness is `grantIsLive()` and not `grantConfersDocument()`'s stricter
 * reading: an inert grant confers nothing *yet*, but its holder was invited to
 * this document and would lose it, which is exactly what the warning is about.
 *
 * Counted in Postgres. The alternative is shipping one row per grant to count
 * them here, on a page load, for a number that goes in one sentence.
 */
export async function documentGrantCount(
	db: Db,
	documentId: string,
	now = new Date()
): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(accessGrant)
		.innerJoin(document, eq(document.id, documentId))
		.where(and(grantIsLive(now), grantCoversDocument()));

	// `::int` in the projection, not a bare `count(*)`: `int8` arrives as a
	// string otherwise, and this is typed `number`.
	return row?.count ?? 0;
}
```

**The `innerJoin` on `document` is what makes `grantCoversDocument()` resolvable** — that predicate references `document.id` and `document.tier`, so the table has to be in the query. Joining it on the id being counted is what restricts it to one document, which is why there is no second `eq` in the `where`.

- [x] **Step 4: Run the tests and watch them pass**

```sh
pnpm test:integration tests/integration/document-grant-count.test.ts
```

Expected: PASS, 4 cases.

- [x] **Step 5: Run it shuffled, on two seeds**

```sh
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=5
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=41
```

Expected: PASS on both. Two seeds rather than one, because phase 4 shipped a case that passed on seed 10 and failed on seed 33 — a single green shuffle proves the ordering it happened to draw, and nothing else.

- [x] **Step 6: Commit**

```sh
npx prettier --write src/lib/server/access/grants.ts tests/integration/document-grant-count.test.ts
git add src/lib/server/access/grants.ts tests/integration/document-grant-count.test.ts
git commit -m "feat(admin): count the live grants a take-down would cost"
```

---

## Task 7: A6 — the rail, the stacked panes, and one filled button

§9.5: the file panel with its replace dropzone; the right rail (Who can see it / History / a danger "Take it down" block whose confirm checkbox names how many active grants reference the document); locale chips with completeness counts.

**[owner] [amends spec] The stacked panes are opt-in, and only the document editor opts in.** §9.5's adopted interpretation — both locale panes visible, chips as status-and-anchor rather than tabs — is right for the screen A6 draws. But `LocaleTabs` is shared by **six** editors (documents, faq, certifications, controls, subprocessors, updates) and only this one has a mockup, so a component-wide change would silently redesign five screens nobody drew and whose specs assert tab visibility. `LocaleTabs` therefore gains `layout`, defaulting to `tabs`. One component with two behaviours is the cost, and it is recorded here as deliberate rather than left to look like drift.

**[owner] [amends spec] The take-down confirmation replaces the `confirm()` dialog.** The delete button currently guards itself with `window.confirm`, which A6's checkbox supersedes — and which is worth being explicit about, because a JS dialog blocks Playwright's event loop entirely: any spec that reaches this button has to register a dialog handler or hang. `admin-requesters.spec.ts` carries exactly that workaround for its own screen. Nothing covers `document-delete` today, which is why nothing has hung yet.

**[owner] A6 comes down to one filled button.** A10 allows one per page and this screen has four (publish, save meta, save translations, upload). §11's walk reads the nav and so never checked a detail route. The rebuild fixes the screen; the walk is left as it is, so the other detail routes are not audited in this phase.

**Files:**
- Modify: `src/lib/components/admin/LocaleTabs.svelte`
- Modify: `src/routes/(admin)/admin/documents/[id]/+page.server.ts`, `+page.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-documents.spec.ts`

**Interfaces:**
- Consumes: `documentGrantCount` (Task 6), `queryEvents`.
- Produces: `LocaleTabs`'s `layout?: 'tabs' | 'stacked'`; the load additionally returns `history` and `liveGrantCount`.

- [x] **Step 1: Write the failing tests**

Append to `tests/e2e/admin-documents.spec.ts`:

```ts
test('the editor shows both locales at once, and who can see the document', async ({ page }) => {
	// §9.5's adopted interpretation: translating with the source visible is the
	// actual task, so the panes are stacked rather than one tab at a time. This
	// deployment runs LOCALES=de,en, so there are two.
	const slug = `stacked-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	// Both title inputs visible, not just the active tab's.
	await expect(page.getByTestId('translation-title-de')).toBeVisible();
	await expect(page.getByTestId('translation-title-en')).toBeVisible();

	// The chips survive as status-and-anchor, keeping their frozen ids.
	await expect(page.getByTestId('locale-tab-de')).toBeVisible();

	// A6's rail.
	await expect(page.getByTestId('document-visibility')).toBeVisible();
	await expect(page.getByTestId('document-history')).toBeVisible();
});

test('taking a document down names what it would cost, and refuses until confirmed', async ({
	page
}) => {
	// §9.5's danger block. The count is the point: a confirm checkbox that says
	// nothing is a checkbox people tick without reading.
	const slug = `takedown-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	const block = page.getByTestId('document-takedown');
	await expect(block).toContainText('0');

	// Unchecked, the button is unavailable — asserted as the *refusal*, which is
  // an attribute that arrives, not a success element that is absent.
	await expect(page.getByTestId('document-delete')).toBeDisabled();

	await page.getByTestId('document-takedown-confirm').check();
	await expect(page.getByTestId('document-delete')).toBeEnabled();
});

test('the editor shows one filled button', async ({ page }) => {
	// A10, on the screen it most visibly failed on: this page had four
	// (publish, save meta, save translations, upload). §11's walk reads the nav
	// and so never saw a detail route.
	const slug = `oneprimary-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.locator('[data-variant="primary"]')).toHaveCount(1);
});
```

Add a `createDocument(page, slug)` helper to that file if one is not already there — the existing first case walks the category-and-document creation flow, so lift its steps into a helper rather than repeating them three times, and have it leave the browser on the editor for the document it made.

- [x] **Step 2: Run them and watch them fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-documents.spec.ts --project=app
```

Expected: FAIL on all three new cases — the `en` pane is `hidden`, there is no rail, no take-down block, and four primary buttons.

- [x] **Step 3: Give `LocaleTabs` a layout**

In `src/lib/components/admin/LocaleTabs.svelte`, add to the props:

```svelte
		completeness,
		layout = 'tabs',
		children
```

and to the type block, after `completeness`:

```svelte
		/**
		 * `tabs` shows one pane at a time; `stacked` shows every pane and turns
		 * the chips into status-and-anchor (spec §9.5, as adopted).
		 *
		 * Opt-in, and `tabs` stays the default, because A6 is the only one of this
		 * component's six call sites with a mockup. Making `stacked` universal
		 * would redesign faq, certifications, controls, subprocessors and updates
		 * with no annotation behind it and no assertion to catch the difference.
		 * One component with two behaviours is the deliberate cost.
		 */
		layout?: 'tabs' | 'stacked';
```

Change the chip's `onclick` and the panes. The chip becomes a link to the pane's anchor under `stacked`, and stays a button under `tabs`:

```svelte
<div class="mb-3 flex gap-2 border-b border-line">
	{#each locales as locale (locale)}
		{@const state = completeness(locale)}
		{#if layout === 'stacked'}
			<!-- An anchor, not a tab: every pane is on screen, so the chip's job is
			     to say how complete a locale is and to jump to it. `locale-tab-`
			     stays as the id — the element moved, the contract did not (§10). -->
			<a
				href="#locale-pane-{locale}"
				data-testid="locale-tab-{locale}"
				class="border-b-2 border-transparent px-3 py-2 text-sm text-ink-muted"
			>
				{@render chip(locale, state)}
			</a>
		{:else}
			<button
				type="button"
				data-testid="locale-tab-{locale}"
				onclick={() => (active = locale)}
				class="border-b-2 px-3 py-2 text-sm {active === locale
					? 'border-ink font-medium'
					: 'border-transparent text-ink-muted'}"
			>
				{@render chip(locale, state)}
			</button>
		{/if}
	{/each}
</div>

{#each locales as locale (locale)}
	<!-- Every pane stays mounted under both layouts, and only visibility
	     changes. Rendering just the active one was right while each locale had
	     its own form; with one form spanning every locale, an unmounted pane
	     posts no fields at all and saving would blank the locales nobody had
	     opened. -->
	<div id="locale-pane-{locale}" hidden={layout === 'tabs' && locale !== active}>
		{@render children(locale)}
	</div>
{/each}
```

and extract the chip's contents into a snippet above that markup, so the two branches cannot drift:

```svelte
{#snippet chip(locale: string, state: { missing: number; total: number })}
	{locale}
	{#if state.missing === 0}
		<CircleCheck size={12} class="ml-1 text-ok" aria-hidden="true" />
	{:else if state.missing === state.total}
		<span class="ml-1 text-xs text-ink-muted">{m.admin_locale_empty()}</span>
	{:else}
		<span class="ml-1 text-xs text-warn">
			{m.admin_locale_fields_missing({ count: state.missing })}
		</span>
	{/if}
{/snippet}
```

- [x] **Step 4: Read the rail's two answers**

In `src/routes/(admin)/admin/documents/[id]/+page.server.ts`, extend the load. Add the imports:

```ts
import { documentGrantCount } from '$lib/server/access/grants';
import { queryEvents } from '$lib/server/audit';
```

and replace the load's return with:

```ts
	const [categories, groups, groupIds, liveGrantCount, events] = await Promise.all([
		listCategories(db),
		listGroups(db),
		documentGroupIds(db, params.id),
		// A6's take-down warning. §4-live, so an inert grant's holder counts:
		// they were invited to this document and would lose it.
		documentGrantCount(db, params.id),
		queryEvents(db, { subjectType: 'document', subjectId: params.id, limit: 5 })
	]);

	return {
		document: doc,
		breadcrumb: doc.slug,
		categories,
		groups,
		groupIds,
		liveGrantCount,
		/**
		 * A6's History block. Projected rather than passed through: a load's
		 * return value is serialised to the browser whether a component reads it
		 * or not, and `queryEvents` returns whole rows — `ip` and `ua` included.
		 * The block renders a date and an action name (precedent:
		 * `requests/[id]`'s own history rail).
		 *
		 * `subjectType: 'document'` deliberately, which means file uploads and
		 * deletions are **not** here: those are recorded against
		 * `document_file` with the document id in `meta`. The block is about the
		 * document's own life — published, archived, retitled — and the file list
		 * above it already says what files exist.
		 */
		history: events.map((event) => ({ id: event.id, at: event.at, action: event.action }))
	};
```

**Every key the existing return already had stays** — `document`, `breadcrumb`, `categories`, `groups`, `groupIds`. The two new ones are additions, and the page's own `$types` is what will tell you if one went missing.

- [x] **Step 5: Rebuild the screen**

In `src/routes/(admin)/admin/documents/[id]/+page.svelte`:

**Imports gain:**

```svelte
	import AuditActionBadge from '$lib/components/admin/AuditActionBadge.svelte';
	import DescriptionList from '$lib/components/ui/DescriptionList.svelte';
	import Notice from '$lib/components/ui/Notice.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { formatDateTime } from '$lib/format';
```

**Add the confirm state** to the `<script>`:

```svelte
	// A6's take-down gate. Local state rather than a `required` checkbox inside
	// the form, because the button has to *read* as unavailable before it is
	// pressed — a native validation message after the click is a refusal the
	// operator discovers too late to be a confirmation.
	let takedownConfirmed = $state(false);
```

**The header keeps one filled button.** Publish is the one — it is the action the screen exists to reach — and the two saves and the upload become `secondary`:

```svelte
<PageHeader title={data.document.slug}>
	{#snippet actions()}
		<Badge tone={STATUS_TONE[data.document.status] ?? 'neutral'} data-testid="document-status">
			{data.document.status}
		</Badge>

		<form method="POST" action="?/setStatus" use:enhance>
			<input type="hidden" name="status" value="published" />
			<!-- The page's one filled button (A10, and §11's assertion). Publishing
			     is what this screen is for; saving a field is how you get there. -->
			<Button variant="primary" data-testid="document-publish">
				{m.admin_publish()}
			</Button>
		</form>

		<form method="POST" action="?/setStatus" use:enhance>
			<input type="hidden" name="status" value="archived" />
			<Button data-testid="document-archive">
				{m.admin_archive()}
			</Button>
		</form>
	{/snippet}
</PageHeader>
```

Change `variant="primary"` to `variant="secondary"` on `document-save`, `translation-save` and `file-upload-{locale}`. Leave every `data-testid` alone.

**Wrap the body in the two-column grid** A6 draws, with the rail second in DOM order so a narrow viewport gets the editor first:

```svelte
<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
	<div>
		<!-- The meta form, the LocaleTabs block and the translations form,
		     exactly as they are today. -->
	</div>

	<div class="grid gap-4">
		<Panel title={m.admin_document_visibility()}>
			<div data-testid="document-visibility" class="grid gap-2 text-sm">
				<!-- Who can see it, from the scope the document already carries. The
				     same component the queue and the grants list use, so three
				     screens cannot come to describe one scope three ways. -->
				<ScopeSummary
					tiers={[data.document.tier]}
					groupIds={data.groupIds}
					documentCount={0}
					groupNames={Object.fromEntries(
						data.groups.map((group) => [group.id, group.names[data.locale] ?? group.slug])
					)}
				/>
				<p class="text-ink-muted">
					{m.admin_document_live_grants({ count: data.liveGrantCount })}
				</p>
			</div>
		</Panel>

		<Panel title={m.admin_document_history()}>
			<ul class="grid gap-2 text-sm" data-testid="document-history">
				{#each data.history as event (event.id)}
					<li class="grid gap-0.5">
						<AuditActionBadge action={event.action} />
						<span class="text-ink-muted">{formatDateTime(event.at, data.locale)}</span>
					</li>
				{:else}
					<li class="text-ink-muted">{m.admin_no_entries()}</li>
				{/each}
			</ul>
		</Panel>

		<!-- §9.5's danger block, and A10's rule that destructive is outlined
		     until pressed. -->
		<Panel title={m.admin_document_takedown()}>
			<div class="grid gap-3" data-testid="document-takedown">
				<Notice tone="danger" title={m.admin_document_takedown()}>
					{m.admin_document_takedown_body({ count: data.liveGrantCount })}
				</Notice>

				<form method="POST" action="?/remove" use:enhance class="grid gap-3">
					<label class="flex items-start gap-2 text-sm">
						<input
							type="checkbox"
							data-testid="document-takedown-confirm"
							bind:checked={takedownConfirmed}
						/>
						<span>{m.admin_document_takedown_confirm({ count: data.liveGrantCount })}</span>
					</label>

					<!-- Replaces the `window.confirm()` this button used to guard
					     itself with. A checkbox naming the cost is a confirmation; a
					     dialog saying "are you sure" is a keystroke. It also unblocks
					     the suite: a JS dialog freezes Playwright's event loop until a
					     handler dismisses it, which is why `admin-requesters.spec.ts`
					     carries one for its own screen. -->
					<Button
						variant="danger"
						data-testid="document-delete"
						disabled={!takedownConfirmed}
						class="justify-self-start"
					>
						{m.admin_delete()}
					</Button>
				</form>
			</div>
		</Panel>
	</div>
</div>
```

Delete the old bottom `<form method="POST" action="?/remove">` block with its `confirm()` handler entirely — the rail's block replaces it, and `document-delete` moves rather than being duplicated.

**Give the file panel its replace dropzone** (§9.5). Replace the `<label>` holding the file input with a drop target that wraps it, keeping `file-input-{locale}` exactly where it is:

```svelte
				<!-- §9.5's replace dropzone. A drop target *around* the input rather
				     than instead of it: with no JavaScript the input is still there and
				     still works, which is the whole reason the id did not move. The
				     handlers only assign what was dropped to the input the form
				     already posts. -->
				<label
					class="grid gap-1 rounded-md border border-dashed px-3 py-4 text-sm sm:col-span-2
						{dropping === locale ? 'border-accent bg-accent-surface' : 'border-line'}"
					ondragover={(event) => {
						event.preventDefault();
						dropping = locale;
					}}
					ondragleave={() => (dropping = null)}
					ondrop={(event) => {
						event.preventDefault();
						dropping = null;
						const input = event.currentTarget.querySelector('input[type=file]');
						if (input instanceof HTMLInputElement && event.dataTransfer)
							input.files = event.dataTransfer.files;
					}}
				>
					<span>{m.admin_file_drop()}</span>
					<input
						data-testid="file-input-{locale}"
						type="file"
						name="file"
						accept="application/pdf"
						required
					/>
				</label>
```

and add the drag state to the `<script>`:

```svelte
	// Which pane is being dragged over — a locale rather than a boolean, because
	// every pane is on screen now and two drop targets must not both light up.
	let dropping: string | null = $state(null);
```

**`event.dataTransfer.files` is assignable to `input.files`** and is the only way to get a dropped file into a form without reading it into memory — which is what makes this a progressive enhancement rather than a second upload path. The route's own size and page-count refusals are untouched and stay reachable, which §9.5 requires: `BODY_SIZE_LIMIT` must still exceed the route's own limit, or adapter-node's 512K default preempts the refusal the route exists to make. That is a deployment setting, not a code change, and `admin-upload.spec.ts`'s over-size case is what proves it still holds.

**Pass the layout** to `LocaleTabs`:

```svelte
<LocaleTabs
	locales={data.locales}
	initial={data.locale}
	completeness={completenessFor}
	layout="stacked"
>
```

Check whether `Button` forwards `disabled` — it spreads `rest` onto the `<button>`, so it does, but confirm the attribute is not swallowed:

```sh
grep -n "disabled" src/lib/components/ui/Button.svelte
```

If `Button` renders an `<a>` when `href` is set, note that `disabled` is meaningless there — this call site has no `href`, so it renders a `<button>` and the attribute applies.

- [x] **Step 6: Add the seven new strings**

`messages/en.json`:

```json
	"admin_document_history": "History",
	"admin_document_live_grants": "{count} live {count, plural, one {grant} other {grants}} can reach it",
	"admin_document_takedown": "Take it down",
	"admin_document_takedown_body": "Deleting this document removes it from the portal and deletes every stored file. {count, plural, =0 {No live grant reaches it.} one {One live grant reaches it, and its holder loses access immediately.} other {# live grants reach it, and their holders lose access immediately.}}",
	"admin_document_takedown_confirm": "{count, plural, =0 {I understand this cannot be undone} one {I understand one person loses access and this cannot be undone} other {I understand # people lose access and this cannot be undone}}",
	"admin_document_visibility": "Who can see it",
	"admin_file_drop": "Drop a PDF here, or choose one",
```

`messages/de.json`:

```json
	"admin_document_history": "Verlauf",
	"admin_document_live_grants": "{count} laufende {count, plural, one {Freigabe} other {Freigaben}} können darauf zugreifen",
	"admin_document_takedown": "Zurückziehen",
	"admin_document_takedown_body": "Wird dieses Dokument gelöscht, verschwindet es aus dem Portal und alle gespeicherten Dateien werden gelöscht. {count, plural, =0 {Keine laufende Freigabe greift darauf zu.} one {Eine laufende Freigabe greift darauf zu; die berechtigte Person verliert den Zugriff sofort.} other {# laufende Freigaben greifen darauf zu; die berechtigten Personen verlieren den Zugriff sofort.}}",
	"admin_document_takedown_confirm": "{count, plural, =0 {Mir ist bewusst, dass dies nicht rückgängig gemacht werden kann} one {Mir ist bewusst, dass eine Person den Zugriff verliert und dies nicht rückgängig gemacht werden kann} other {Mir ist bewusst, dass # Personen den Zugriff verlieren und dies nicht rückgängig gemacht werden kann}}",
	"admin_document_visibility": "Wer es sehen kann",
	"admin_file_drop": "PDF hier ablegen oder auswählen",
```

**Check the plural syntax against a message that already uses it** — `admin_locale_fields_missing` is the precedent in this repo, and inlang message-format is particular about the declaration. If `paraglide:compile` rejects these, copy that message's exact shape rather than guessing:

```sh
grep -n "admin_locale_fields_missing" -A 12 messages/en.json
```

- [x] **Step 7: Run the tests and watch them pass**

```sh
pnpm check
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-documents.spec.ts tests/e2e/admin-upload.spec.ts tests/e2e/admin-content.spec.ts tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: all PASS. `admin-upload.spec.ts` is the important one — nine of its cases drive `file-input-{locale}` and `file-upload-{locale}` inside a pane that was hidden and is now not, and it must pass **untouched**. `admin-content.spec.ts` drives the five editors that kept `layout="tabs"`, and is what says the default did not move.

- [x] **Step 8: Mutate, to prove the take-down gate can fail**

Temporarily drop `disabled={!takedownConfirmed}` and re-run:

```sh
pnpm test:e2e tests/e2e/admin-documents.spec.ts --project=app -g 'names what it would cost'
```

Expected: FAIL on `toBeDisabled()`. Restore, re-run, expect PASS.

- [x] **Step 9: Commit**

```sh
npx prettier --write src/lib/components/admin/LocaleTabs.svelte "src/routes/(admin)/admin/documents/[id]/+page.server.ts" "src/routes/(admin)/admin/documents/[id]/+page.svelte" messages/en.json messages/de.json tests/e2e/admin-documents.spec.ts
git add -A
git commit -m "feat(admin): A6 — a rail, both locales at once, and a take-down that names its cost"
```

---

## Task 8: A8 — the secret appears where it is minted

§9.7's resolution, verbatim: the new-token form posts to the **list route's** action (`action="/admin/tokens?/mint"`), so the response renders the list page with the reveal block above the table. The secret then exists only in that one POST response body — never in a URL, never in a cookie, never stored — and "I have stored it" is a plain navigation back to the clean list URL. **No new state anywhere.**

**`tests/e2e/api.spec.ts` must pass untouched.** It fills the form on `/admin/tokens/new`, submits, and reads `token-value`. After this change that element renders on the list page instead — which the spec cannot tell apart, because it never asserts the URL between those two steps. That is the contract this task is built to keep, and the reason the reveal keeps its three ids.

> **Corrected while executing, 2026-09-11 — three things below are wrong; the spec's §9.7 carries the amended version.**
>
> 1. **Step 2's `use:enhance` cannot work.** Kit applies an action result only when `location.pathname === action.pathname` (`app/forms.js`), so an enhanced cross-route post discards it — the credential would be lost with no error. The form must be a plain native POST, which is also what makes dismissal work: the browser sits on `?/mint`, so `token-done` is a real navigation. Step 6's suggested remedy (an `onsubmit` handler) is worse than the problem, because it leaves the URL clean and that link then does nothing.
> 2. **Step 6's path (1) does land on the list page**, and the decision the owner took is a `redirect(303, '…/tokens/new?error=<field>')` from the `mint` action. `error-token` stays where it is; a new e2e case pins it, using `capabilities` rather than `name`, because `name` is natively `required` and never reaches the server.
> 3. **`api.spec.ts` needed exactly one edit**, and not the kind this task was guarding against: `submitAndWait`'s **response-URL predicate**, since §9.7's whole point is that the POST target moves. Every frozen id survived verbatim. Verified by running it untouched first — five cases time out on `waitForResponse`.
>
> Step 4's `admin_token_created_column` is also not needed: `admin_token_created` **is** the list's "Created" header, not a reveal title. The reveal reuses `admin_token_value` and `admin_token_shown_once`; only `admin_token_done` is new.

**Files:**
- Modify: `src/routes/(admin)/admin/tokens/+page.server.ts`, `+page.svelte`
- Modify: `src/routes/(admin)/admin/tokens/new/+page.server.ts`, `+page.svelte`
- Test: `tests/e2e/api.spec.ts` (**unchanged** — it is the evidence)

**Interfaces:**
- Produces: the list route's `mint` action, returning `{ token: string }` or `fail(400, { field })`.

- [x] **Step 1: Move the action**

Cut the whole `mintSchema` const and the `actions` block out of `src/routes/(admin)/admin/tokens/new/+page.server.ts` and paste them into `src/routes/(admin)/admin/tokens/+page.server.ts`, renaming the action from `default` to `mint`. The new file's `actions` becomes:

```ts
export const actions: Actions = {
	/**
	 * Minting lives on the **list** route, not on the form's own (spec §9.7).
	 * A8 puts the reveal on the list, and the secret exists in exactly one
	 * place: this action's response body. Posting here is what puts it there —
	 * the alternative is a redirect carrying it in a URL, or a flash cookie, and
	 * both write the one credential the caller is supposed to hold to somewhere
	 * it can be read again.
	 *
	 * Dismissing the reveal is therefore a plain navigation to this route's
	 * clean URL. **No new state anywhere**, which is the property that matters.
	 */
	mint: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await request.formData();
		const parsed = mintSchema.safeParse({
			name: form.get('name'),
			// One repeated `capabilities` field per checked box, as the tier
			// checkboxes on /admin/rules do it.
			capabilities: form.getAll('capabilities').map(String),
			expiresAt: form.get('expiresAt') ?? '',
			labelIds: form.getAll('labelIds').map(String)
		});

		if (!parsed.success) {
			return fail(400, { field: String(parsed.error.issues[0]?.path[0] ?? 'name') });
		}

		// `createToken` records the audit event itself, with the name and
		// capabilities but never the credential (spec §7.2).
		const { token } = await createToken(getDb(), { ...parsed.data, staffId: staff.id });

		// Returned to the page, never persisted and never logged: this is the one
		// moment the credential exists outside the caller's hands (spec §3.2).
		return { token };
	},

	revoke: async ({ request, locals }) => {
		// … unchanged
	}
};
```

Move `mintSchema` with its comments intact — the end-of-day expiry comment is the kind of reasoning that is expensive to rediscover — and move the imports it needs (`API_CAPABILITIES`, `createToken`) into the list route's import block. Then delete from `new/+page.server.ts` everything except its `load` and the imports that load still uses (`listLabels`, `getDb`, `requireAdmin`).

**A `+page.server.ts` with a `load` and no `actions` is fine.** What is not fine is leaving an unused import behind: `pnpm lint` fails on it, which is the check that catches a half-finished move.

- [x] **Step 2: Point the form at the list route**

In `src/routes/(admin)/admin/tokens/new/+page.svelte`, give the form its action and delete the reveal block. The form tag becomes:

```svelte
<!-- Posts to the *list* route (spec §9.7), so the response renders the list
     with the reveal above the table. An absolute route path rather than a
     relative `?/mint`, because the action is not on this route. -->
<form
	method="POST"
	action={`${localizePath('/admin/tokens', data.locale)}?/mint`}
	use:enhance
	class="grid max-w-lg gap-4"
>
```

Add `localizePath` to the imports if it is not there. Delete the whole `{#if form?.token} … {/if}` block, including its `token-created`, `token-value` and `token-done` elements — they move to the list page in the next step and must not exist in two places, or every assertion on them becomes a strict-mode violation.

**Keep `error-token`**: a failed mint returns `fail(400, { field })` from the list route's action, and `use:enhance` renders that result on the page the form is on. Check after Step 4 that a rejected mint still shows it.

- [x] **Step 3: Put the reveal on the list**

In `src/routes/(admin)/admin/tokens/+page.svelte`, change the props to take `form`, and add the block between the `PageHeader` and the table:

```svelte
	let { data, form }: PageProps = $props();
```

```svelte
{#if form?.token}
	<!-- A block, not a modal (A8, kept as written): a modal would be the only
	     path to the secret, and closing it by accident would lose it. Above the
	     table because the token it belongs to is the row that just appeared. -->
	<div class="mb-6 max-w-prose">
		<Notice tone="warn" title={m.admin_token_created()} data-testid="token-created">
			<div class="grid gap-2">
				<p>{m.admin_token_created_hint()}</p>
				<code data-testid="token-value" class="block rounded bg-panel-muted p-2 font-mono break-all"
					>{form.token}</code
				>
				<!-- "I have stored it" is a navigation to this route's clean URL, and
				     that is the whole dismissal mechanism: the secret was only ever in
				     the POST response body, so leaving the page is what disposes of
				     it. No state to clear, nothing to persist. -->
				<a
					href={localizePath('/admin/tokens', data.locale)}
					data-testid="token-done"
					class="underline underline-offset-4"
				>
					{m.admin_token_done()}
				</a>
			</div>
		</Notice>
	</div>
{/if}
```

Add `Notice` to the imports. Check which of `admin_token_created`, `admin_token_created_hint` and `admin_token_done` already exist — they were rendered on the `new` page, so they should — and add only what is missing:

```sh
grep -n "admin_token_created\|admin_token_done" messages/en.json
```

- [x] **Step 4: Migrate the table to per-column cells**

§5.2: *as each screen is rebuilt in phases 4 and 5, it moves to real per-column `ColumnDef`s, replacing that page's one large `{#if key === '…'}` chain.* This is A8's screen, so this is when its table moves. Every `data-testid` in the chain is frozen and every one of them keeps its place.

In `src/routes/(admin)/admin/tokens/+page.svelte`, delete the `columns` `$derived` block and the `{#snippet cell(row, key)}` chain, and declare the cells as snippets in the template:

```svelte
{#snippet nameCell(row: Row)}
	<span data-testid="token-name-{row.id}">{row.name}</span>
{/snippet}

{#snippet capabilitiesCell(row: Row)}
	<span class="font-mono text-sm">{row.capabilities.join(', ')}</span>
{/snippet}

{#snippet labelsCell(row: Row)}
	<span class="font-mono text-sm">{row.labels.join(', ') || '—'}</span>
{/snippet}

{#snippet statusCell(row: Row)}
	<Badge tone={statusTone(row)} data-testid="token-state-{row.id}">
		{statusLabel(row)}
	</Badge>
{/snippet}

{#snippet createdCell(row: Row)}{day(row.createdAt)}{/snippet}

{#snippet lastUsedCell(row: Row)}
	<!-- Coarsened to five minutes by the writer (spec §3.5), so this is
	     "was it used", not an access log. -->
	{day(row.lastUsedAt) ?? m.admin_token_never_used()}
{/snippet}

{#snippet revokeCell(row: Row)}
	{#if !row.revokedAt}
		<form method="POST" action="?/revoke" use:enhance>
			<input type="hidden" name="id" value={row.id} />
			<Button size="sm" data-testid="token-revoke-{row.id}">{m.admin_revoke()}</Button>
		</form>
	{/if}
{/snippet}
```

with the row type in the `<script>`:

```svelte
	// From the load through `$types`, never from `$lib/server/**`.
	type Row = PageData['tokens'][number];
```

and `import type { PageData, PageProps } from './$types';`. The `DataTable` call becomes:

```svelte
	<DataTable
		rows={data.tokens}
		testIdPrefix="token"
		searchText={(row) => [row.name, row.capabilities.join(' ')].join(' ')}
		columns={[
			{ key: 'name', header: m.admin_token_name(), cell: nameCell, sortValue: (row) => row.name },
			{ key: 'capabilities', header: m.admin_token_capabilities(), cell: capabilitiesCell },
			{ key: 'labels', header: m.admin_token_labels(), hideBelow: 'md', cell: labelsCell },
			{ key: 'status', header: m.admin_status(), cell: statusCell },
			{
				key: 'created',
				header: m.admin_token_created_column(),
				hideBelow: 'md',
				cell: createdCell,
				sortValue: (row) => row.createdAt.getTime()
			},
			{
				key: 'lastUsed',
				header: m.admin_token_last_used(),
				cell: lastUsedCell,
				// Never-used last under either direction: a token nobody has called
				// is not the oldest, it is unknown, and an operator sorting this
				// column is looking for the one that has gone quiet.
				sortValue: (row) => row.lastUsedAt?.getTime() ?? 0
			},
			{ key: 'revoke', header: '', cell: revokeCell }
		]}
	/>
```

**`m.admin_token_created_column()` is a new key, not the existing `admin_token_created`.** That one is the reveal block's *title* ("Token created") and this is a column header ("Created"); Task 8 Step 3 reuses the first, so the second cannot be the same message. Add:

`messages/en.json`: `"admin_token_created_column": "Created",`
`messages/de.json`: `"admin_token_created_column": "Erstellt",`

- [x] **Step 5: Run the tests and watch them pass**

```sh
pnpm check
pnpm lint
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/api.spec.ts tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: all PASS, and **`api.spec.ts` unchanged** — `git status` must show it unmodified. If it needed an edit, a frozen id moved and the change is wrong; find out which before touching the file.

- [x] **Step 6: Check the two paths the tests do not cover**

Manually, with `pnpm dev` running:

1. Submit the form with an empty name. Expected: it stays on `/admin/tokens/new` and shows `error-token`. This is the path Step 2's note is about — if the failure renders on the list page instead, `use:enhance` is not doing what this task assumes and the form needs its own `onsubmit` handler.
2. With JavaScript disabled, submit a valid form. Expected: a full-page POST that lands on `/admin/tokens` with the reveal visible. This is the no-JS path, and it is the one that proves the design does not depend on `use:enhance` at all.

Record what you saw. If (1) lands on the list page, stop and raise it — the fix is a decision about where a rejected mint belongs, not a workaround.

- [x] **Step 7: Commit**

```sh
npx prettier --write "src/routes/(admin)/admin/tokens/+page.server.ts" "src/routes/(admin)/admin/tokens/+page.svelte" "src/routes/(admin)/admin/tokens/new/+page.server.ts" "src/routes/(admin)/admin/tokens/new/+page.svelte" messages/en.json messages/de.json
git add -A
git commit -m "feat(admin): A8 — the secret is revealed on the list that mints it"
```

---

## Task 9: Amend the spec, file what was not built, gate the phase

Seven decisions in this plan depart from the spec as written. The spec is the governing document and is cited from code comments, so it says what the code does or it misleads the next reader — the same correction §2.3 carries from phase 1, §7 from phase 2, §8 from phase 3 and §4, §5 and §9 from phase 4.

**Files:**
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`
- Modify: `docs/superpowers/backlog.md`
- Modify: `docs/superpowers/plans/2026-09-10-admin-redesign-phase-5-content-settings.md`

- [x] **Step 1: Amend §2.4**

Record that the sentence *"The same helper backs A7's live readout (§9.6) and `brandingCss()`'s normalisation — one implementation, three callers"* is **wrong and was not implemented as written**. There are four implementations and three of them are load-bearing: `$lib/contrast.ts` for the client-side readout, `branding.ts`'s linear-space arithmetic for the ramp derivation (a different domain — closed-form luminance scaling on triples, not a ratio between hexes), and the two unit tests' own copies, which exist *because* a contrast guarantee checked with the function that produced the colours is not checked at all. Both test files say so themselves. Name the trap: a future reader tidying this into one module deletes the independence that makes the ramp's contrast claim evidence.

- [x] **Step 2: Amend §9.4**

Record three things. The tone scheme is **by verb**, with the reasoning: 91 actions, 28 subject families, 31 verbs, and the verbs cluster (23 `updated`, 15 `created`, 14 `deleted`). Name the four tone groups and the two deliberate choices inside them — `archived` and `retired` grouped with the deletions because both take something out of service and A6 draws take-down as danger; `warn` unused, because amber would have to mean "needs attention" and nothing in an immutable ledger does. Record that the tone falls back to neutral for an unrecognised action, and why that is load-bearing rather than defensive: the log is append-only and holds rows written by every version that ever ran, including actions a later release stopped declaring.

Record that **sorting on this screen sorts the page, not the table**, and that this is the honest reading of `manualPagination` — a header click reorders the hundred rows in the payload; wiring it to the query string would be a server-sort feature and `queryEvents` orders by `seq` deliberately.

Record that **Newer does not exist and was not invented** — see Step 5.

- [x] **Step 3: Amend §9.5 and §9.6**

§9.5: record that the stacked panes are an **opt-in `layout` prop** and that only the document editor passes it, with the reason (six call sites, one mockup) and the cost stated (one component, two behaviours). Record that the take-down confirmation **replaces the `window.confirm()`** the delete button guarded itself with, and both reasons: a checkbox naming the cost is a confirmation where a dialog is a keystroke, and a JS dialog blocks Playwright's event loop until a handler dismisses it. Record that "active grants" means **§4-live** — an inert grant counts, an expired one does not — and that this is `documentGrantCount`, which reaches liveness through `grantIsLive` rather than through the stricter `grantConfersDocument`. Record that the history block reads `subjectType: 'document'` and therefore does **not** include file uploads and deletions, which are recorded against `document_file`. Record that A6 came down to **one filled button**, Publish, and that §11's walk was left nav-only, so the other detail routes are not audited.

§9.6: record that **Discard is a link**, not a `type="reset"`, because there is no client state to roll back and a reset after a failed submit would restore the rejected values. Record that the readout measures the operator's primary colour against **their own surface colour**, which is the pair §2.4 measures and the pair a portal visitor has to resolve — not against the console, which the page's own copy says branding does not affect.

- [x] **Step 4: Amend §12**

Record what phase 5 landed: A5, A6, A7, A8, plus two pieces of shared groundwork the phase list did not schedule — `DataTable`'s density and `$lib/contrast.ts` — and one refactor §4 had been asking for since phase 4 wrote its liveness inline (`grantIsLive`). Note that `settings/access` and `settings/integrations` were deliberately left out: §12 scopes the phase as A5–A8, neither has a mockup, and inventing layouts for them would make the design mine rather than the A-series'.

- [x] **Step 5: File the one thing that was not built**

Add to `docs/superpowers/backlog.md`, under **Product gaps**:

```markdown
**`AUDIT-NO-NEWER` — the audit log pages backwards and cannot page forward again.**
Phase 5, 2026-09-10. §9.4 says "Cursor display and Newer/Older keep their contract", but only Older
exists: `queryEvents` takes `beforeSeq` and nothing else, so an auditor three pages deep has to clear
the filter and start over. Not invented in phase 5, on §8.5.3's precedent — A2 draws a `withdrawn`
status, no such status exists, and a layout phase is the wrong place to add behaviour that needs its
own test surface.

The fix is small and known: an `afterSeq` on `AuditFilter`, ordered `seq ASC` and reversed in JS
before it is returned, plus a `Newer` link built the way `older` already is. What makes it worth
doing deliberately rather than incidentally is the cursor's edge: the newest page must not offer a
Newer link, and "am I on the first page" is not answerable from a keyset cursor alone without asking
for one row more in the other direction — the same trick `+page.server.ts` already uses for Older.
```

- [x] **Step 6: Tick this plan's checkboxes**

Every `- [ ]` in this file becomes `- [x]`. Phase 2 shipped with all 55 unticked and the git log was the only record of progress.

- [x] **Step 7: Run the whole suite**

```sh
lsof -ti :4173 | xargs kill
pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Then the integration suite shuffled, on **two** seeds, because this phase adds one integration file and changes one:

```sh
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=5
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=41
```

§11's contract-preservation rule says every spec but the ones this plan names should pass on markup this phase changed. The files this plan edits deliberately are `tests/e2e/admin-audit.spec.ts`, `tests/e2e/admin-documents.spec.ts`, `tests/e2e/admin-upload.spec.ts` and the new `tests/e2e/admin-branding.spec.ts`. **`api.spec.ts` needing a change is a signal that A8's move broke its contract** — find out which id moved before editing it.

- [x] **Step 8: Commit**

```sh
npx prettier --write docs/superpowers/specs/2026-09-08-admin-redesign-design.md docs/superpowers/backlog.md docs/superpowers/plans/2026-09-10-admin-redesign-phase-5-content-settings.md
git add -A
git commit -m "docs(admin): amend §2.4, §9.4, §9.5 and §9.6 where phase 5 decided what they left open"
```

---

## Notes for the executor

**Three of the four screens need something that does not exist yet, and Tasks 1–3, 5 and 6 are those things.** Do not start a screen before its groundwork task is committed. A5 without the tone map is a colour picked per call site; A7 without `$lib/contrast.ts` is a component importing a server module, which `vite build` will refuse in a way that reads as a bundler problem rather than as an architecture one.

**`api.spec.ts` is the whole evidence for Task 8, and its value is that it is untouched.** It fills a form on one page and reads a revealed secret; the point of §9.7's resolution is that the secret moves pages and the spec cannot tell. If you find yourself editing it, the move is wrong. — *Corrected on execution: one edit was needed, to the response-URL `submitAndWait` waits on. The id contract held; the URL was always going to move. See the block at the head of Task 8.*

**`admin-upload.spec.ts` is the whole evidence for Task 7's stacked panes.** Nine cases drive a file input inside a pane that used to be `hidden`. A pane that is now always visible cannot break them — but a pane that is now always visible *and* whose id changed will break all nine at once, which is what the frozen-id rule is for.

**The plural messages are the most likely thing to go wrong in Task 7.** inlang's message-format wants a declaration for a plural selector, and `admin_locale_fields_missing` is the one message in this repo that already has one. Copy its shape. `pnpm check` runs `paraglide:compile` first, so a malformed message fails there and not at render time — which is the good outcome, but the error names the message and not the syntax problem.

**One filled button is per *rendered page*, not per route file.** Task 7 leaves A6 with Publish as the only `primary`. If a later change adds a second, §11's walk will not catch it, because the walk reads the nav and this is a detail route. The e2e case added in Task 7 Step 1 is the only thing watching that screen — do not delete it as redundant.

**And the general one, from the things that already cost a day.** Reading a diff tells you what the code says, not what it does. Three tasks here ask you to mutate the code and watch a case fail; a stale server on 4173 makes that ritual meaningless in both directions. Run it.
