# Admin redesign — Phase 6, the sweep — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Photograph every console screen at the viewports §12 names, compare the eight that have a mockup against their figure, fix what phases 1–5 got wrong, and file the rest — then close the redesign.

**Architecture:** Phase 6 is the only phase that discovers its own work, so it is built as a harness, a corpus, and a triage rather than as a list of edits. Tasks 1 and 2 build the thing that produces evidence: a capture harness that reuses the e2e server, database and OIDC sign-in rather than reproducing them, and a seed that puts real rows and real German strings on the eight screens a figure covers. Tasks 3 and 4 are the passes themselves, each ending in a findings table rather than a diff. Task 5 is the only task that edits a screen, and it is gated by a triage rule written before any finding exists, so that the phase cannot quietly turn into a redesign of the redesign. Task 6 files what §12 owes and amends the spec.

**Tech Stack:** Playwright (against `build/index.js`, the adapter-node server the Dockerfile names), SvelteKit (Svelte 5 runes), Tailwind v4, Drizzle + postgres-js.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` — §12 schedules this phase; §7.4 (A9), §8 (A1), §9.1–§9.7 (A2–A8) and §2.3 (A10) are what the pass compares against. `docs/superpowers/specs/2026-09-06-admin-visual-design.md` §9 is the source of the portal-pass entry Task 6 files.

---

## Global Constraints

- **The mockups landed on 2026-09-11 and are `docs/design/admin-redesign/A1.png` … `A10.png`, plus `A1d.png`.** Eleven files for ten figures: A1 has a dark variant, captioned *"token redefinition only"*. Each figure carries its own caption bar naming the screen, the route, the viewport, the locale and what it is demonstrating — read that bar first, because it is the figure's own statement of what it is evidence for, and three of this plan's tasks were rewritten once it was read.
- **Each figure's caption bar is authoritative over this plan.** Where a caption and a sentence here disagree, the caption wins and the plan gets corrected — that already happened once, to Task 4.
- **This phase writes no migration, no audit action, and no new route.** Everything it touches is markup, tokens, copy, and two documents. A finding that needs any of those three is a finding to **file**, not to fix — Task 5's triage rule is what enforces it.
- **Existing `data-testid`s and accessible names are frozen** (spec §10). A fix in Task 5 may move an element; it may not rename one.
- **Every new or changed string lands in `messages/en.json` and `messages/de.json` together**, in the same commit, in each file's existing sorted order. German is formal (*Sie*). **Insert by hand next to the neighbouring key, not by a sorted-insert script** — `admin_locale_fields_missing` is a multi-line message object and a naive "first key greater than mine" scan lands inside it (cost twenty minutes in phase 4).
- **The figures are English, except A9, which is German.** This is the opposite of what an earlier draft of this plan assumed from §7.4's German column names, and it decides the capture matrix: **A1–A8 and A10 are drawn in English at 1440×900**, and **A9 is drawn in German at 900×900** — its caption bar says so in as many words. So the comparison runs in English, and German is captured at both widths as §13's stress case: *"Where a mockup measurement and a real string conflict, the string wins and the rhythm gives."* Three passes, not two, and the third is a locale rather than a viewport.
- Colour reaches a call site through a `--ui-` token or not at all (`tests/unit/admin-palette.test.ts`); `text-ink-faint` never carries information; no primitive or page may carry an arbitrary font size (`tests/unit/type-scale.test.ts`). Under the retuned ladder `text-xs` means *micro-label*, not "small". A Task 5 fix that reaches for a raw hex or a raw `text-[13px]` is the wrong fix and the unit suite will say so.
- **Build page hrefs with `localizePath()`, never `resolve()`** — `hooks.ts`'s reroute strips the locale prefix, so `/de/admin/audit` is not a route id.
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- **Before trusting an e2e or capture result: `lsof -ti :4173 | xargs kill`.** `reuseExistingServer` is true locally, so a server left listening by an interrupted run serves a **stale build** and photographs code that is not in the working tree. For this phase that failure mode is worse than usual: a stale capture does not error, it just quietly documents last week's console.
- The capture harness needs `pnpm dev:up` running, and its deployment has `LOCALES=de,en`.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `tests/e2e/shots.spec.ts` | Create. The capture harness: sign in, seed, walk the manifest in three passes, write PNGs. Skipped unless `SHOTS=1`. |
| `docs/design/admin-redesign/` | Read-only input, supplied 2026-09-11. `A1.png`–`A10.png` plus `A1d.png`. |
| `screenshots/` | Output. Already gitignored — no `.gitignore` change is needed, and none should be made. |
| `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md` | Create. The pass's actual deliverable: one row per finding, its verdict, and where it went. |
| Whatever Task 5's triage admits | Modify. Unknowable before Task 3 runs; bounded by the triage rule, not by a file list. |
| `docs/superpowers/backlog.md` | Modify. Files `PORTAL-DESIGN-PASS`; closes `REDESIGN-MOCKUPS-MISSING`; amends `REDESIGN-DEFERRED-SURFACES` and `TYPE-DESCRIPTION-WEIGHT` with what the pass found. |
| `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` | Modify. §12's phase 6 entry, plus whatever AMEND rows Task 5 produces. |

---

## Task 1: A harness that photographs the console

§12 asks for "a screenshot pass at 1440×900 and 900×900", and both are right — see Task 4. Nothing in the repository takes a screenshot. The harness has to reach a signed-in console against a migrated database, which is three things `playwright.config.ts` already does — a standalone Node script would reproduce the webServer block, and that block is the one piece of this repository that must not be duplicated (it carries `ORIGIN`, `BODY_SIZE_LIMIT` and `ADDRESS_HEADER`, each of which is load-bearing for a reason CLAUDE.md records).

So the harness is a spec file that is not a test: it lives in `tests/e2e/`, reuses `signInAsAdmin` and `gotoAdmin`, and skips itself unless `SHOTS=1`. `pnpm test:e2e` keeps costing what it costs and gains one skipped entry, which is also how a reader discovers the harness exists.

**Files:**
- Create: `tests/e2e/shots.spec.ts`

**Interfaces:**
- Produces: `screenshots/{1440x900-en,1440x900-de,900x900-de}/<slug>.png`, one per route in the manifest.

- [x] **Step 1: Write the manifest and the capture loop**

Create `tests/e2e/shots.spec.ts`:

```ts
import { mkdir } from 'node:fs/promises';
import { test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * Not a test — a capture harness for phase 6's screenshot pass (spec §12).
 *
 * Here in `tests/e2e/` rather than in a standalone script because the built
 * server, the throwaway database and the OIDC sign-in already exist here, and
 * `playwright.config.ts`'s webServer block must not be duplicated: it carries
 * ORIGIN, BODY_SIZE_LIMIT and ADDRESS_HEADER, each for a reason a second copy
 * would lose.
 *
 * Skipped unless SHOTS=1, so a normal `pnpm test:e2e` neither pays for it nor
 * forgets it is here.
 */
test.skip(!process.env.SHOTS, 'a capture harness, not an assertion — set SHOTS=1 to run it');

/**
 * Three passes, matched to what the figures actually are rather than to a
 * viewport list. A1–A8 and A10 are drawn in **English at 1440×900**; A9 is
 * drawn in **German at 900×900** and says so in its caption bar. So the
 * comparison pass is English-wide, the A9 pass is German-narrow, and
 * German-wide is the third — §13's stress case, where a long German label meets
 * a layout measured against an English one.
 *
 * The 900px height is not incidental: §7.2 accepts a scrolling nav, and 900px
 * against 21 entries in five groups is the fit that acceptance was for.
 */
const PASSES = [
	{ label: '1440x900-en', width: 1440, height: 900, locale: 'en' },
	{ label: '1440x900-de', width: 1440, height: 900, locale: 'de' },
	{ label: '900x900-de', width: 900, height: 900, locale: 'de' }
];

/**
 * Every console route that needs no record id, **unprefixed** — each pass
 * prefixes its own locale, because the same route has to be photographed in
 * both and a hardcoded `/de` would make the English comparison impossible.
 *
 * The screens a figure covers are marked; the rest are photographed for the
 * defect sweep — overflow, a clipped label, a table that escapes its panel —
 * which is worth having even where no figure exists to compare against.
 */
const ROUTES: [slug: string, path: string][] = [
	['overview', '/admin'], // A1, A1d
	['insights', '/admin/insights'],
	['requests', '/admin/requests'], // A2
	['grants', '/admin/grants'], // A4, and A9 in the narrow pass
	['grants-new', '/admin/grants/new'],
	['audit', '/admin/audit'], // A5
	['documents', '/admin/documents'],
	['documents-new', '/admin/documents/new'],
	['documents-categories', '/admin/documents/categories'],
	['agreements', '/admin/agreements'],
	['agreements-new', '/admin/agreements/new'],
	['certifications', '/admin/certifications'],
	['certifications-new', '/admin/certifications/new'],
	['controls', '/admin/controls'],
	['controls-new', '/admin/controls/new'],
	['controls-groups', '/admin/controls/groups'],
	['subprocessors', '/admin/subprocessors'],
	['subprocessors-new', '/admin/subprocessors/new'],
	['faq', '/admin/faq'],
	['faq-new', '/admin/faq/new'],
	['updates', '/admin/updates'],
	['updates-new', '/admin/updates/new'],
	['groups', '/admin/groups'],
	['rules', '/admin/rules'],
	['rules-new', '/admin/rules/new'],
	['labels', '/admin/labels'],
	['facts', '/admin/facts'],
	['requesters', '/admin/requesters'],
	['tokens', '/admin/tokens'], // A8
	['tokens-new', '/admin/tokens/new'],
	['settings-branding', '/admin/settings/branding'], // A7
	['settings-access', '/admin/settings/access'],
	['settings-integrations', '/admin/settings/integrations'],
	['states', '/admin/_states'] // A10
];

test('photograph the console', async ({ page }) => {
	// Three viewports over thirty-odd routes, behind a sign-in and a seed that
	// drives real admin forms. The 30s default is for an assertion, not a walk.
	test.setTimeout(15 * 60 * 1000);

	await signInAsAdmin(page);

	for (const pass of PASSES) {
		await page.setViewportSize({ width: pass.width, height: pass.height });
		await mkdir(`screenshots/${pass.label}`, { recursive: true });

		for (const [slug, path] of ROUTES) {
			await gotoAdmin(page, `/${pass.locale}${path}`);
			// Viewport-clipped, not `fullPage`: a mockup is a fixed frame, and a
			// full-page capture of the audit log compares against nothing.
			await page.screenshot({ path: `screenshots/${pass.label}/${slug}.png` });
		}
	}
});
```

- [x] **Step 2: Run it and look at what came out**

```sh
lsof -ti :4173 | xargs kill
SHOTS=1 pnpm test:e2e tests/e2e/shots.spec.ts --project=app
ls screenshots/1440x900-en | wc -l
```

Expected: PASS, and **34** files in each of the three directories.

Open `screenshots/1440x900-en/overview.png`. Expected: a signed-in console with the sidebar, the top bar and the Overview — not a login screen, not a 500. If it is a login screen, `signInAsAdmin` landed somewhere other than `/admin` and the walk photographed the redirect; fix that before going on, because every later step reads these files as evidence.

Check one German capture too — `screenshots/1440x900-de/overview.png` — and confirm it is actually in German. `signInAsAdmin` asserts a landing on `/admin$`, and the locale prefix is applied per navigation rather than per session, so an English capture in the German directory means the prefix is being stripped somewhere and the whole third pass is worthless.

- [x] **Step 3: Confirm the harness stays out of the way**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e 2>&1 | tail -5
```

Expected: `173 passed` and `1 skipped`. The skip is the harness declining to run without `SHOTS=1`. If the count of passing tests moved, the harness is executing in a normal run and the `test.skip` guard is wrong.

- [x] **Step 4: Commit**

```sh
npx prettier --write tests/e2e/shots.spec.ts
git add tests/e2e/shots.spec.ts
git commit -m "test(admin): a harness that photographs the console, for phase 6's sweep"
```

---

## Task 2: A deployment worth photographing

An empty table photographs nothing. §13's risk is that "the mockups' pixel rhythm will not survive 21 nav entries and real German strings", and an empty-state `EmptyState` is neither. The eight screens carrying a figure each need at least one realistic row before a comparison means anything.

The seed drives the real admin forms rather than inserting rows, for the reason `seedRequestForAgreement` already gives: what a screenshot has to show is a console an operator could have produced. It also means the audit log fills itself — every step below writes events, which is A5's corpus at no extra cost.

**Files:**
- Modify: `tests/e2e/shots.spec.ts`

**Interfaces:**
- Consumes: `seedRequestForAgreement(page, db)` from `tests/helpers/admin.ts`, which returns `{ requestId, documentId, documentSlug, agreementSlug, email }` and leaves a **pending, verified** request whose proposal names one agreement.
- Produces: three more manifest entries — `request-detail` (A3), `document-detail` (A6) and `grant-detail` — whose paths carry ids only known at run time.

- [x] **Step 1: Add the seed**

In `tests/e2e/shots.spec.ts`, add to the imports:

```ts
import { randomUUID } from 'node:crypto';
import { API_CAPABILITIES } from '../../src/lib/api-types';
import { createDb } from '../../src/lib/server/db';
import { gotoAdmin, seedRequestForAgreement, signInAsAdmin, submitAndWait } from '../helpers/admin';
import type { Page } from '@playwright/test';
```

and below the `ROUTES` declaration:

```ts
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

/**
 * Puts a row on each of the eight screens a figure covers, by driving the forms
 * an operator would drive. Returns the manifest entries whose ids only exist
 * once the seed has run.
 *
 * An approval rather than an inserted grant, and a minted token rather than an
 * inserted one, because a screenshot's job here is to show a console somebody
 * could have produced — a hand-inserted row can be in a state the forms cannot
 * reach, and then the figure is compared against a screen that does not exist.
 */
async function seedConsole(page: Page): Promise<[slug: string, path: string][]> {
	const { db, close } = createDb(databaseUrl);
	try {
		const seeded = await seedRequestForAgreement(page, db);

		// Approve it, which is what puts a grant on A4 and a decided row on A2.
		// The proposal names an agreement, so the grant waits on acceptance —
		// which is §4's reading and exactly what A4 draws, rather than a
		// shortcoming of the seed.
		await gotoAdmin(page, `/de/admin/requests/${seeded.requestId}`);
		await submitAndWait(page, 'decision-approve', '?/approve');

		// A8 needs a token on the list. Minted through the form so the reveal
		// block the phase-5 move produced is on screen when the shot is taken.
		await gotoAdmin(page, '/de/admin/tokens/new');
		await page.getByTestId('token-name').fill(`shots-${randomUUID().slice(0, 8)}`);
		for (const capability of API_CAPABILITIES) {
			await page.getByTestId(`token-capability-${capability}`).check();
		}
		await submitAndWait(page, 'token-create', '/admin/tokens');

		const grantId = await page
			.getByTestId(/^grant-row-/)
			.first()
			.getAttribute('data-testid');

		// Unprefixed, like ROUTES — each pass adds its own locale.
		return [
			['request-detail', `/admin/requests/${seeded.requestId}`], // A3
			['document-detail', `/admin/documents/${seeded.documentId}`], // A6
			...(grantId
				? ([['grant-detail', `/admin/grants/${grantId.replace('grant-row-', '')}`]] as [
						string,
						string
					][])
				: [])
		];
	} finally {
		await close();
	}
}
```

and in the test body, between the sign-in and the viewport loop:

```ts
	const seeded = await seedConsole(page);
```

changing the inner loop's source to `[...ROUTES, ...seeded]`.

> **Note on the grant id:** the read above assumes `/de/admin/grants` is on screen after the token mint, which it is not — the mint lands on `/de/admin/tokens`. Step 2 is where that gets found and fixed; it is called out here so the executor recognises it as the expected first failure rather than a mystery. Navigate to `/de/admin/grants` via `gotoAdmin` before reading the row, and check the actual test id `DataTable` emits on that page (`testIdPrefix` composes as `{prefix}-{row.id}` with **no `-row-` segment** — CLAUDE.md records this as a shared-component trap; read what the page passes rather than what this plan guessed).

- [x] **Step 2: Run it and fix what it finds**

```sh
lsof -ti :4173 | xargs kill
SHOTS=1 pnpm test:e2e tests/e2e/shots.spec.ts --project=app
```

Expected on the first run: a failure in `seedConsole`, most likely the grant-id read described above. Fix it against the page's real test id, not against this plan's guess, and re-run until the walk completes with **37** files per viewport directory.

- [x] **Step 3: Gate on the eight screens actually having content**

Open each of these at `1440x900` and confirm it shows a populated screen rather than an `EmptyState`. This is the gate the rest of the phase rests on — a comparison against an empty screen is not a comparison.

- [x] `overview.png` (A1) — tiles carry non-zero counts, "Needs attention" has at least one entry
- [x] `requests.png` (A2) — at least one row, segment pills carry counts
- [x] `request-detail.png` (A3) — the decision rail, its three blocks, and the history
- [x] `grants.png` (A4) — at least one grant row with a state badge
- [x] `audit.png` (A5) — a dense ledger of real events, tone badges visible
- [x] `document-detail.png` (A6) — the rail, both locale panes, the take-down block
- [x] `settings-branding.png` (A7) — the contrast readout with a verdict
- [x] `tokens.png` (A8) — the minted token's row

Where one is empty, extend `seedConsole` until it is not, and re-run. Record nothing yet — Task 3 is where findings get written down.

- [x] **Step 4: Commit**

```sh
npx prettier --write tests/e2e/shots.spec.ts
git add tests/e2e/shots.spec.ts
git commit -m "test(admin): seed the console the sweep photographs"
```

---

## Task 3: The wide pass — eight screens against eight figures

The comparison §12 schedules. One figure, one PNG, side by side, at 1440×900.

**This task produces a document, not a diff.** Nothing is fixed here. Separating the looking from the fixing is deliberate: a pass that fixes as it goes stops being a pass at the first interesting defect, and the screens photographed after it are compared against a console that has since moved.

**Files:**
- Create: `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`

- [x] **Step 1: Confirm the figures are there**

```sh
ls docs/design/admin-redesign/
```

Expected: `A1` … `A10`, in whatever image format they arrived in. **If this directory is empty or missing, stop and ask the repository owner for the files.** Do not proceed by comparing against the spec's prose — the prose is what phases 1–5 already built from, so a "comparison" against it can only ever agree with itself.

- [x] **Step 2: Open the findings document**

Create `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`:

```markdown
# Phase 6 — what the screenshot pass found

The sweep §12 schedules. Captures under `screenshots/<viewport>/<slug>.png`, produced by
`tests/e2e/shots.spec.ts` with `SHOTS=1`; figures under `docs/design/admin-redesign/`.

Every row is a difference between a figure and the screen that shipped. A difference is not
automatically a defect — §13 settles the tie in advance: *"Where a mockup measurement and a real
string conflict, the string wins and the rhythm gives."* The **Verdict** column says which way each
one went, and the triage rule in phase 6's plan, Task 5, is what decided it.

## A1 — Overview (§8)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A2 — Requests (§9.1)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A3 — Request detail (§9.2)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A4 — Grants (§9.3)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A5 — Audit log (§9.4)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A6 — Document editor (§9.5)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A7 — Branding (§9.6)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A8 — API tokens (§9.7)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A9 — Narrow viewport (§7.4)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## A10 — Type scale (§2.3)

| # | What differs | Verdict | Where it went |
| - | ------------ | ------- | ------------- |

## The other twenty-nine screens

No figure covers these. What was looked for is breakage rather than divergence: a string escaping its
container, a table escaping its panel, a control overlapping its neighbour, an empty state where the
seed put a row.

| Screen | What is wrong | Verdict | Where it went |
| ------ | ------------- | ------- | ------------- |
```

- [x] **Step 3: Compare, figure by figure**

For each pair below, open both and record every difference in the matching table. Record **what you see**, not what you would do about it — the verdict column stays empty until Task 5.

- [x] A1 ↔ `screenshots/1440x900-en/overview.png` — the four tiles (§8.1), "Needs attention" as a registry (§8.2), Portal & delivery (§8.3), the embedded table (§8.4). **A1's top bar draws a global search field, a notification bell and "Last sign-in 4 Sep, 16:20"** — all three are `REDESIGN-DEFERRED-SURFACES`, deliberately absent. Record the absence once, as confirmation of that entry, not as three findings.
- [x] A1d ↔ the same capture, read for the dark ramp only. Its caption says **"token redefinition only"** — so a difference in *layout* between A1 and A1d is a defect in the figure's terms, and a difference in colour is the ramp doing its job. This is §2.4's contrast assertion in visual form.
- [x] A2 ↔ `screenshots/1440x900-en/requests.png` — segments, counts, columns, the aged reading. **A2 draws a `Withdrawn` status**, which is the fourth deferred surface; same treatment as A1's three.
- [x] A3 ↔ `screenshots/1440x900-en/request-detail.png` — **the rail hints, already read off the figure.** A3 does not put a sentence under each heading, which is what §9.2 guessed at: it puts a **short right-aligned note beside the heading** — `OR DENY` carries *"Reason is sent to the requester"*, `OR ASK FOR MORE INFORMATION` carries *"Stays pending"* — and the panel's own intro sentence does the explaining: *"Approving sends a download link immediately and writes an audit event. It cannot be undone — only revoked."* Confirm against the capture and record the delta. Note also that A3 draws a **third action, "Send a question"**, which may not exist; if it does not, that is a FILE, not a FIX.
- [x] A4 ↔ `screenshots/1440x900-en/grants.png` — **the segments, already read off the figure.** A4 draws **Active 38 · Expiring soon 2 · Ended 104 · All 142, defaulting to Active.** Phase 4 shipped `['live', 'blocked', 'all']` defaulting to `all` (`src/lib/admin-types.ts:60`). Also: a blocked grant gets its **own full-width sub-row** under its grant — A4's caption is explicit that this is the point, *"never a red sentence squeezed into a cell"* — and a revoked row stays visible, struck through, with **the time and reason under the badge**. The reason is the one piece §9.2 already decided against ("*'and reason' comes out*"), so that half is an AMEND and the rest is not.
- [x] A5 ↔ `screenshots/1440x900-en/audit.png` — the 32px ledger row, the tone per verb, Copy JSON, the immutability line. A5 draws **both a `Newer` and an `Older` pager button**, `Newer` disabled at the head of the list — which is `AUDIT-NO-NEWER`, filed in phase 5. Confirm, do not re-file.
- [x] A6 ↔ `screenshots/1440x900-en/document-detail.png` — the rail, the stacked panes, the take-down block, one filled button. A6's take-down checkbox reads *"I understand 2 active grants reference this document"*, which is exactly what phase 5's `documentGrantCount` was built for.
- [x] A7 ↔ `screenshots/1440x900-en/settings-branding.png` — the live readout and its verdict, Save/Discard, "What this affects". A7's readout renders as a **badge reading `5.4:1 on white`** beside the hex field, and "What this affects" is a four-item list whose last item is a **negative**: *"Not this console"*.
- [x] A8 ↔ `screenshots/1440x900-en/tokens.png` — the reveal above the table, the per-column cells. A8's dismiss control is labelled **"I have stored it"** and its caption insists the reveal is *"a block on the page, not a modal"*, which is what phase 5 built.
- [x] A10 ↔ `screenshots/1440x900-en/states.png` — the states sheet, primitive by primitive. **`TYPE-DESCRIPTION-WEIGHT` is answered by the figure**: A10's type ladder reads `28/600` page title, `14.5/600` panel title, **`13.5/300` page description**, `12.5/500` primary table cell, `10/500` micro-label, `12.5` mono. `--text-base` is `0.84375rem` = **13.5px**, so A10's description step **is** `text-base`, and `TYPE-DESCRIPTION-WEIGHT`'s entry is right exactly as phase 1 wrote it: the console's descriptions are `text-sm` (12.5px) today and belong one step up at weight 300. The entry's blocker also stands — `--text-base--font-weight: 300` cannot come back, because the portal's body copy reads `text-base` and would render public prose at 300. The fix is therefore `text-base font-light` **at the two call sites** (`PageHeader` at `size="md"`, and `Panel`), never at the token. Triage as FIX; the token stays untouched.

- [x] **Step 4: Sweep the other twenty-nine**

Page through the remaining `1440x900-en` captures looking for breakage rather than divergence. Then page through `1440x900-de` for the same routes: this is where §13's German risk shows up, and a label that fits in English and wraps in German is a finding against the layout, not against the translation. Record anything visibly wrong in the last table, naming the locale.

- [x] **Step 5: Commit the findings**

```sh
npx prettier --write docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md
git add docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md
git commit -m "docs(admin): what the wide screenshot pass found"
```

---

## Task 4: A9's breakpoint, and the column that sheds at the wrong one

**An earlier draft of this task was wrong, and A9's own caption is what corrected it.** That draft reasoned that §12's 900×900 could not see A9, because the grants columns are declared `hideBelow: 'md'` and Tailwind's `md` is 768px — so a 900px frame would show them and photograph nothing. The arithmetic was right and the conclusion was backwards. A9's caption states the intended breakpoint outright:

> *"Unter 1024 px wird aus der Seitenleiste ein Band: alle 20 Einträge bleiben im DOM, das Band scrollt horizontal. Die Spalten „Firma" und „Erteilt" wandern in die Detailansicht."*

Below **1024px** — `lg`, not `md`. So §12's 900×900 is exactly the right frame, the third viewport that draft added is unnecessary and has been removed from Task 1, and what the arithmetic actually found is a **defect**: the shell already reflows at `lg` (`src/routes/(admin)/admin/+layout.svelte:39` grids at `lg:`, and the nav is a horizontal strip below it), but the two grants columns shed at `md`. A9 draws one frame in which both happen together. The build has them 256px apart.

This task confirms that against the captures and records it; Task 5 fixes it.

**Files:**
- Modify: `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`

- [x] **Step 1: Confirm the two breakpoints really do disagree**

```sh
grep -n 'hideBelow' 'src/routes/(admin)/admin/grants/+page.svelte'
grep -n 'lg:grid-cols\|admin-nav' 'src/routes/(admin)/admin/+layout.svelte'
```

Expected: the grants columns at `hideBelow: 'md'`, and the shell gridding at `lg:`. Then open `screenshots/900x900-de/grants.png`.

Expected, and this is the finding: **the nav is a horizontal strip** (because 900 < 1024) **and Firma/Erteilt are still in the table** (because 900 > 768). A9 shows the strip with those columns gone.

If instead the columns are already absent at 900, then `HIDE_BELOW` does not mean what it reads as, this whole finding evaporates, and the rest of this task must not be written. Check the capture before writing anything down.

- [x] **Step 2: Compare A9 against the German narrow capture**

A9 is `/de/admin/grants` at 900×900 in German, which is precisely `screenshots/900x900-de/grants.png`. Record in the A9 table:

- [x] The columns — the finding from Step 1
- [x] The nav strip: all 20 entries stay in the DOM and the strip scrolls horizontally, with a visible scrollbar and deliberately no fade (§7.2). A9 draws the group label `ARBEIT` inline at the strip's head, before the entries.
- [x] The segment pills in German — A9 reads `Aktiv 38 · Läuft bald ab 2 · Beendet 104`, which corroborates A4's vocabulary and gives the German strings the Task 5 fix will need. Note that A9 omits `Alle`, and A4 includes `All 142`; A4 is the wide frame and governs.
- [x] The blocked sub-row survives the narrow frame as a full-width row rather than collapsing into the cell
- [x] Nothing overflows horizontally on any `900x900-de` capture — page through all 37

- [x] **Step 3: Record what this does *not* change about §12**

§12's viewports were right. Do **not** write the amendment the earlier draft of this task specified — there is nothing to amend, and an amendment saying 900×900 was wrong would be false. What §12 gains in Task 6 is the "Landed with…" paragraph every other phase has, and this finding belongs in the findings document and in `HIDE_BELOW`'s call site, not in §12's schedule.

- [x] **Step 4: Commit**

```sh
npx prettier --write docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md
git add docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md
git commit -m "docs(admin): the narrow pass — A9 sheds at lg, the grants list sheds at md"
```


## Task 5: Triage — fix, file, or amend

The only task that edits a screen. Every finding from Tasks 3 and 4 gets exactly one of three verdicts, and the rule is written here, before the findings are known, so that the phase cannot expand to fit whatever the pass happened to turn up.

**The rule:**

- **FIX** — the screen fails something §2–§9 already states, and the repair is markup, a token, or copy. A clipped string, a wrong `--ui-` token, a missing `hideBelow`, a heading at the wrong step of the ladder, an overflow. These are defects in what phases 1–5 built and this phase owns them.
- **FILE** — the repair needs a migration, a new route, a new audit action, a data model, or a decision the spec does not contain. Goes to `backlog.md` with an id, in the form the file already uses.
- **AMEND** — the figure and the shipped screen differ and **the shipped screen is right**. §13 settles this in advance for the common case: where a mockup measurement and a real string conflict, the string wins. The spec gets a `**Amended in phase 6:**` paragraph in the relevant section saying what the figure shows, what shipped, and why the difference stands.

A finding with no verdict is not triaged. A finding whose verdict is FIX but which turns out to need a migration was triaged wrong — move it to FILE rather than growing the phase.

**Files:**
- Modify: `docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md`
- Modify: whatever the FIX rows name
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`, for the AMEND rows

- [x] **Step 1: Assign a verdict to every row**

Fill the **Verdict** column of every table with `FIX`, `FILE` or `AMEND`. Leave **Where it went** empty for now.

Two rows deserve naming in advance, because the backlog already predicted them:

- **A3's rail hints** and **A4's segments** — whatever Task 3 found, these are the two things `REDESIGN-MOCKUPS-MISSING` says phase 4 decided blind. If the figure agrees with what shipped, the verdict is AMEND and the amendment says the guess was right, which is worth recording precisely because nobody could have known. If it disagrees, it is FIX unless the disagreement needs a mechanism.
- **`TYPE-DESCRIPTION-WEIGHT`** — if A10 shows descriptions at `text-base` weight 300, the verdict is FIX **only if** the change can be made at the `PageHeader` and `Panel` call sites without moving `--text-base--font-weight`, which phase 1 removed on purpose to keep public prose off weight 300. If it cannot, it stays FILE and the entry gets amended with what A10 actually shows.

- [x] **Step 2: Apply the FIX rows, smallest first**

One commit per screen, not one per finding — a screen's fixes are read together. For each:

```sh
npx prettier --write <the files>
pnpm check
```

Expected: 0 errors. Then, for a screen with an e2e spec:

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/<the spec>.spec.ts --project=app
```

Expected: PASS. A fix that breaks a spec is a fix that moved a frozen id or changed a behaviour the suite pins — revisit it rather than editing the spec file to match.

- [x] **Step 3: Write the FILE rows into the backlog**

Each gets an id in the file's existing style (`SCREAMING-KEBAB`), a phase and date stamp (`Phase 6, 2026-09-11`), and prose that says what is wrong, what it would take, and why it was not done now. Add them under `## Open`, in the subsection that fits (`Product gaps` for most of these).

- [x] **Step 4: Write the AMEND rows into the spec**

Each becomes a `**Amended in phase 6:**` paragraph in the section that owns the screen, following the form phases 2–5 already used: what the figure shows, what shipped, and the reason the difference stands.

- [x] **Step 5: Fill in "Where it went"**

Every row gets a commit sha, a backlog id, or a spec section. A row with an empty cell here is a finding nobody acted on.

- [x] **Step 6: Re-photograph and confirm the fixes landed**

```sh
lsof -ti :4173 | xargs kill
SHOTS=1 pnpm test:e2e tests/e2e/shots.spec.ts --project=app
```

Open the captures for every screen a FIX touched. Expected: the defect is gone and nothing beside it moved. **This step is the reason the harness exists** — a fix reasoned about in a diff and never looked at is exactly the failure CLAUDE.md's closing paragraph records twice.

- [x] **Step 7: Commit the findings document**

```sh
npx prettier --write docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md docs/superpowers/backlog.md
git add docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-findings.md docs/superpowers/backlog.md
git commit -m "docs(admin): triage the sweep — what was fixed, filed and amended"
```

---

## Task 6: File what §12 owes, and close the redesign

§12 names five backlog entries for this phase: "global search, notification bell, staff last-sign-in, requester withdrawal (§8.5.3), and the portal design pass the prior spec's §9 already lists as owed."

**Four of the five are already filed.** `REDESIGN-DEFERRED-SURFACES` was written in phase 1 and covers global search, the notification bell, staff last-sign-in and requester withdrawal, with a paragraph on what each would need. Re-filing them would put two entries in the file for one piece of work, which is the failure the file's own reliability note at the top is about.

**The fifth is not filed anywhere.** The portal pass is referenced from inside `PORTAL-TYPE-RESIDUE` — "All three belong to the portal pass `2026-09-06-admin-visual-design.md` §9 already owes" — but that spec's §9 lists four obligations and none of them is written down as work.

**Files:**
- Modify: `docs/superpowers/backlog.md`
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`

- [x] **Step 1: File the portal pass**

In `docs/superpowers/backlog.md`, under `## Open` → `### Product gaps`, after the `REDESIGN-DEFERRED-SURFACES` entry:

```markdown
**`PORTAL-DESIGN-PASS` — the public portal never got the pass the console got.** Phase 6,
2026-09-11. `2026-09-06-admin-visual-design.md` §9 put the portal out of scope and listed what a
portal pass owes: **adopting the primitives**, **merging `portal/Badge.svelte` into
`ui/Badge.svelte`**, **deciding how `--tc-primary` composes with `--ui-accent`** when an operator has
set both, and **a `prefers-color-scheme` dark palette that an operator's three branding colours do
not break**. Six phases later the portal still inherits the token layer and keeps its markup, which
was the deliberate choice each time and is now the only surface of the product that has not been
designed.

Two open entries are pieces of this one and should be closed by it rather than separately:
`PORTAL-TYPE-RESIDUE` (portal form controls, the `<h2>`-to-page-title proportion, and 13.5px body
copy — all three name this pass as their owner) and the remainder of `NOTICE-GLYPH-COLLISION`, which
phase 4 narrowed to `Field`'s validation triangle and left alone precisely because `Field` is a
shared primitive the portal renders, so changing it is a portal change.

The hard half is the third item, and it is a design decision rather than a task: an operator's three
brand hexes define the **light** theme only, and CLAUDE.md records why — two free-form hex values
carry no information about how they behave on a dark ground. Whoever takes this decides what a dark
portal does with a brand colour before writing any CSS.
```

- [x] **Step 2: Close `REDESIGN-MOCKUPS-MISSING`**

The entry's own closing condition is "Until they land under `docs/design/admin-redesign/`". They have, and the comparison it was blocking has run. Move it to `## Closed` under a `### Closed 2026-09-11` heading (create the heading; it goes above `### Closed 2026-09-10`), and give it a closing paragraph in the form the other closed entries use — what landed, and what the comparison it unblocked actually decided about A3's rail hints and A4's segments.

- [x] **Step 3: Amend `REDESIGN-DEFERRED-SURFACES` rather than re-filing it**

Append to that entry:

```markdown
**Re-read in phase 6, 2026-09-11, and left open unchanged.** §12 scheduled these four as entries for
phase 6 to file; phase 1 had already filed them here, so phase 6 filed nothing and checked instead
that the figures still show what this entry says they show. They do. The fifth entry §12 named — the
portal pass — was the one genuinely missing, and is now `PORTAL-DESIGN-PASS`.
```

- [x] **Step 4: Amend §12's phase 6 entry with what the phase actually was**

Append to the phase 6 entry in the spec (below the viewport amendment Task 4 added), in the form phases 4 and 5 already use — "**Landed with …**" — naming: the capture harness as groundwork this list did not schedule, the third viewport, the count of findings by verdict, and the fact that four of the five backlog entries were already filed so only `PORTAL-DESIGN-PASS` was new.

- [x] **Step 5: Tick this plan's checkboxes**

Every `- [x]` in this file becomes `- [x]`. A plan left unticked reads as abandoned.

- [x] **Step 6: Run the whole suite**

```sh
pnpm lint
pnpm check
pnpm test:unit
pnpm test:integration
lsof -ti :4173 | xargs kill
pnpm test:e2e
```

Expected: lint clean, 0 check errors, and every suite green — 880 unit, 582 integration, 173 e2e passing with 1 skipped, plus whatever Task 5's fixes added. **Do not report a number you did not read off the output.**

- [x] **Step 7: Commit**

```sh
npx prettier --write docs/superpowers/backlog.md docs/superpowers/specs/2026-09-08-admin-redesign-design.md docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-sweep.md
git add docs/superpowers/backlog.md docs/superpowers/specs/2026-09-08-admin-redesign-design.md docs/superpowers/plans/2026-09-11-admin-redesign-phase-6-sweep.md
git commit -m "docs(admin): file the portal pass, close the mockups entry, gate phase 6"
```

---

## Notes for the executor

**The mockups gate Task 3, not Tasks 1 and 2.** Build the harness and the seed first; they are useful whether or not the figures ever arrive, and by the time they are working the files may be there. If Task 3 opens on an empty `docs/design/admin-redesign/`, stop and ask rather than improvising a comparison.

**Do not let the triage grow the phase.** The rule in Task 5 exists because a screenshot pass is the single easiest place in a project to start redesigning. Three verdicts, one of them "file it", and the phase ends.

**A stale server photographs stale code, silently.** `reuseExistingServer` is true locally. Every capture run in this plan is preceded by `lsof -ti :4173 | xargs kill` for that reason and not as a ritual — a capture of a server built before your fix looks exactly like a capture of one built after it.

**The captures are gitignored on purpose.** `screenshots/` is already in `.gitignore`. Ninety-odd PNGs regenerated on every run are not a deliverable; the findings document is. Do not add them to the repository, and do not remove the ignore.

**`pnpm test:e2e` gains a skipped test in Task 1.** That is the harness declining to run. If the suite's passing count changes at any point in this phase for a reason other than a spec you deliberately added, something ran that should not have.

---

## Where this phase actually finished

Tasks 1–4 and the first half of Task 5 landed on 2026-09-11 in `81fbbca`…`a46a017`. Tasks 5 and 6
were completed later the same day, and the second sitting found three things the first had left:

- **Task 5 Step 4 had not been done at all** — no `**Amended in phase 6:**` paragraph existed, for
  seventeen AMEND rows. They are now in §7.2, §7.3, §8, §9.1, §9.3, §9.4, §9.5, §9.6, §9.7 and §9.9.
- **Task 5 Step 5 was empty for forty rows**, which is the step whose whole point is that "a row with
  an empty cell here is a finding nobody acted on". Eleven of them were FIX rows that had been neither
  applied nor filed. Seven were applied (`1656535`), one was re-triaged to AMEND, and three joined
  `REDESIGN-STRUCTURAL-GAPS`, which now names every screen-shaped row.
- **A3-2 was wrong, and so was the backlog entry written from it.** The third decision branch is
  built and reachable; only the mail A3 implies is missing. Both were corrected by opening
  `+page.server.ts` rather than by re-reading the figure.

Step 6 also exposed a gap in the harness itself, twice over: the request-detail entry pointed at the
request the seed approves, so A3's subject — the decision rail — was never in a capture, and the
photographed document had no file, so A6's File panel photographed as "No entries yet." Both are
fixed in `abdc6ee`, and the second one mattered to the reading: half of the finding that called that
panel empty was the layout and half was the fixture.

**Then the ten FIX rows were applied too** (`1827475`), on a second decision by the repository owner
after the destinations were filled in and it became visible that eleven rows the pass had verdicted
FIX were neither fixed nor filed. A5's disclosure, header line and second search box; A1's embedded
table header; A3's provenance sentence; A6's panel order; A7's two columns, field groups and logo
control; and A9's narrow-width operator block. Two of them did not survive contact with the code
unchanged, and both are recorded in §9.4 rather than quietly dropped: **A5's match count** is a
`COUNT` over an append-only table the load avoids by design, and **removing the audit search box**
took the filtered-empty e2e case with it, since that table was the one with rows by construction.

`REDESIGN-STRUCTURAL-GAPS` now holds four readings rather than fourteen, and every one of the four
needs a mechanism the console does not have.

