# Admin redesign — Design

**Date:** 2026-09-08
**Status:** Approved design.
**Author:** Moritz Friedrich (CISO, Matchory), with Claude
**Governing design:** `docs/superpowers/specs/2026-08-28-trust-center-design.md`
**Supersedes in part:** `2026-09-06-admin-visual-design.md` — its token *mechanism* is kept verbatim
and its §9 (what a portal pass still owes) is still owed. Its accent values, type literals and nav
grouping are replaced here.
**Reference:** the mockups A1–A10, in `docs/design/admin-redesign/` as `A1.png`–`A10.png` plus
`A1d.png`. They landed on 2026-09-11, five phases after phase 1 was told to commit them
(`REDESIGN-MOCKUPS-MISSING`, now closed); every "A4" below was a dangling reference until then, and
phase 6 is the comparison that was waiting on them.

Section references of the form "§6.5" are to the governing design unless a document is named.
References of the form "A4" are to the mockup of that number.

---

## 1. What this is, and what it is not

The admin area received a design layer on 2026-09-07: a token indirection that survives dark mode,
eight primitives extracted from class strings that already existed, a grouped sidebar with an active
state. That work stands. This document is the next thing, and it is a different kind of change:
**the mockups alter the information architecture, not only the appearance.**

Concretely, the parts that are not repainting:

- `/admin` stops being the analytics dashboard and becomes a **work queue** (A1). The analytics
  panels move to `/admin/insights`.
- The sidebar's groups change identity — `access` → **WORK**, `integrations` → **DATA** — API tokens
  moves into SETTINGS, the `audit` group dissolves, and Overview becomes a real nav entry.
- A **top bar** appears, carrying a breadcrumb.
- A grant acquires a **Blocked** reading that no column stores (§4, below).
- The table layer becomes **TanStack Table**, which is a dependency and an API, not a style.

The parts that are repainting are nonetheless specified here, because A10 states the rules with the
reasons attached and those reasons are the durable part.

### 1.1 Out of scope, deliberately

The mockups draw three things the data model cannot answer, and they are **not** built here. They are
not stubbed either: an inert search box is a promise the console does not keep.

| Deferred | Why it is not a detail |
| --- | --- |
| Global search (A1–A8 header) | A cross-entity keyset search over requesters, grants and documents, with its own exposure question — an approver must not find what their role hides. |
| Notification bell | Requires a per-staff read model and a decision about what is worth interrupting somebody for. |
| "Last sign-in 4 Sep, 16:20" | Nothing records staff sign-in times. Adding it is an audit-surface decision, not a column. |

Each gets a backlog entry in §12. The top bar is designed so their absence is not a hole: the
breadcrumb sits left, the theme control sits right, and nothing gapes in between.

The public portal is out of scope except where this work reaches it unavoidably (§2.3). The prior
spec's §9 remains the statement of what a portal pass owes.

---

## 2. Token layer

### 2.1 The mechanism does not change

`@theme inline`, both ramps declared once in `:root`, two dark selectors containing nothing but
`var()` references, `--ui-` disjoint from branding's `--tc-`. The reasoning is in
`2026-09-06-admin-visual-design.md` §2.1 and is not restated. `tests/unit/theme-tokens.test.ts`
already pins every structural half of it, and a values-only edit passes it untouched — which is the
point, and also the gap §2.4 closes.

### 2.2 Accent becomes teal

`--ui-light-accent: #1f7a5a`, with `--ui-light-accent-hover` a step darker and
`--ui-light-accent-surface` the pale teal A1's active nav item and `info` badges use.

The dark ramp is **derived, not reused**: `#1f7a5a` against `--ui-dark-panel` (`#161a21`) is near
3.3:1 (measured during implementation; an earlier draft of this section estimated 2.6:1 and was
wrong, though both fail the 4.5 bar), so `--ui-dark-accent` is a lightened teal chosen to clear
4.5:1 there. All ten mockups are
light, so the dark ramp has no drawn reference and §2.4's assertions are the only thing standing
between it and a plausible-looking failure.

Neutrals, `ok`, `warn`, `danger` and their surfaces keep their current values. A10's notices read
softer than today's badges because they are large tinted fills rather than pills, not because the
hues changed. If they still read wrong once `Notice` exists, that is a value edit in `:root`.

### 2.3 Type scale: Tailwind's own steps, retuned

A10 specifies five sizes with weights. They are expressed by **retuning Tailwind's default steps**,
not by adding named tokens — so call sites read `text-sm` and `text-2xl` rather than the
`text-[13px]`, `text-[15px]` and `text-[11px]` literals currently scattered across `Panel`,
`DataTable`, `DescriptionList` and the admin layout.

| Step | Value | Weight | A10 role | Was |
| --- | --- | --- | --- | --- |
| `--text-xs` | 0.625rem (10px) | 500 | micro-label · table head · dl term | 12px |
| `--text-sm` | 0.78125rem (12.5px) | 500 | primary table cell, badge, button, mono | 14px |
| `--text-base` | 0.84375rem (13.5px) | — | page and panel description | 16px |
| `--text-lg` | 0.90625rem (14.5px) | 600 | panel title | 18px |
| `--text-2xl` | 1.75rem (28px) | 600 | page title | 24px |

`xl` and `3xl` keep their values; the portal's page title uses `3xl` and must stay 30px, which is why
the console's 28px title takes `2xl` rather than growing `xl`.

Weights ride on the step as `--text-2xl--font-weight` and friends — also default tokens — so "28/600"
is one declaration rather than a size plus a `font-semibold` every call site must remember.

**`base` is the exception, and states no weight.** A10's 300 is for the console's page and panel
descriptions, but `base` is the one step both surfaces share for different purposes: consequence 1
below moves the portal's ~40 body-copy sites onto it, and clamping the step would render public
trust-page prose at 300 — lighter *and* smaller, on the surface whose whole pitch is auditor
legibility. A10's 300 for descriptions is therefore **not implemented anywhere**: the console's descriptions are `text-sm` (`PageHeader.svelte` at `size="md"`, which every admin call site uses, and `Panel.svelte`), not `text-base`, so there is no call site carrying the weight today. Whoever adopts `text-base` for descriptions in a later phase applies the 300 there. Tracked as `TYPE-DESCRIPTION-WEIGHT` in the backlog

**Two consequences, both real work rather than side effects to discover later.**

1. **`app.css` is imported by the root layout, so the portal shares this ladder.** The portal uses
   `text-sm` forty times for body copy; left alone it would render public trust-page prose at
   12.5px. Every portal type utility moves up one step (`text-sm` → `text-base`, and so on) —
   roughly 48 utilities, all inside `(portal)` routes and portal components. The ladder stays
   single-sourced.

   **The portal keeps public proportions only where the portal owns the call site.** The bump
   reaches `(portal)` routes and `components/portal`; it does not reach the shared `ui/`
   primitives the portal also renders — 14 `PageHeader`, 10 `Button`, 8 `Panel`, 8 `EmptyState`,
   4 `Field`, 3 `Input`. Those carry the console's sizes, so on a public page the page
   description went 16 → 13.5px under an unchanged 30px title, a panel title 18 → 14.5px, and a
   `Field` label, `Input` and md `Button` 14 → 12.5px on the request and subscribe forms. This is
   **accepted, not pending**: the retuned ladder has no 16px step, so `text-base` → `text-lg`
   would also take the description to weight 600, and the alternatives — a `.portal-shell`-scoped
   step override, or a scale branch on six primitives and every future one — both buy back the
   old sizes with a second ladder to keep in sync. A portal that reads one step denser is the
   cheaper end of that trade.

   **The rule holds only where the step shrank.** `xl` is not retuned and `2xl` *grew* (24 → 28px),
   so `text-xl` → `text-2xl` is not size-preserving: it takes the portal's five section `<h2>`s from
   20px to 28px, against a `text-3xl` (30px) page title. Those five stay `text-xl`.
2. **`text-xs` changes meaning.** Forty-seven admin call sites currently use it for "small" — the
   theme buttons, the staff role chip, the audit-sink `!` marker. Under the new ladder it means
   micro-label. Phase 1 includes a mechanical pass moving the ones that meant "small" to `text-sm`.

### 2.4 Contrast becomes an assertion

`theme-tokens.test.ts` gains a relative-luminance helper and, **for both ramps**:

- accent on panel ≥ 4.5:1, accent on canvas ≥ 4.5:1 (text)
- accent on panel ≥ 3:1 (the focus ring, WCAG 1.4.11)
- accent-ink on accent ≥ 4.5:1 (a filled primary button)
- accent on accent-surface ≥ 4.5:1, accent-hover on panel ≥ 4.5:1
- `ok` / `warn` / `danger` each on their own `-surface` ≥ 4.5:1 — every `Badge` and every `Notice`
  draws exactly that pair, and light `warn` measures 4.85

This converts A7's "5.4:1 on white" readout from an annotation into a build-time invariant, and it is
what stops a later palette edit from quietly failing.

**Amended in phase 5. The sentence that stood here — *"The same helper backs A7's live readout (§9.6)
and `brandingCss()`'s normalisation — one implementation, three callers"* — is wrong, and was not
built.** There are **four** implementations of WCAG luminance in this repository and three of them are
load-bearing:

- `$lib/contrast.ts` — the ratio between two hexes, for A7's readout. It has to run in the browser as
  the operator drags a colour picker, and a component may never import `$lib/server/**`.
- `src/lib/server/content/branding.ts` — closed-form luminance *scaling* on linear-light sRGB
  triples, which is what deriving the accent ramp needs. A different question in a different domain,
  not a caller of the first.
- `tests/unit/branding-accent.test.ts` and `tests/unit/theme-tokens.test.ts` — one copy each, and
  **their independence is the assertion**. A contrast guarantee checked with the same function that
  produced the colours is not checked at all: a sign error would cancel out and the suite would stay
  green. Both files say so in their own comments.

Name the trap, because it is the kind a tidy-up walks into: a future reader consolidating these into
one module deletes the independence that makes the ramp's contrast claim evidence, and nothing fails.

---

## 3. Dependencies

Two, both chosen with the console's posture in mind: a self-hosted single container, a CSP with no
third-party origins, and an auditability pitch that makes a dependency tree part of the product.

- **`@lucide/svelte`** — roughly 25 glyphs: one per nav entry, the badge glyphs A10 requires, panel
  and header marks. Imports are per-icon, so the bundle carries only what is used. Nothing is fetched
  at runtime, so the CSP is untouched. The nav's icon arrives as a new field on `AdminSection`, which
  keeps adding a section the one-line change its comment promises.
- **`@tanstack/svelte-table` 9.2.4** — stable, `svelte: ^5.0.0` peer. §5 is its whole design.

---

## 4. "Blocked" — a derived reading, and why it is honest

A1's fourth tile and A4's sub-row both report a grant that cannot be honoured. There is no such
`GrantState`, and there must not be: `recordRequirements` already **refuses** a decision whose
required agreement has no renderable version, so that the failure lands at the decision, where a
person is present, rather than at the click-through, where one is not and `acceptance_due_at` is
already running.

A grant therefore cannot be born blocked. It can only *become* blocked, by exactly two drifts:

1. the effective version was retired, or
2. `LOCALES` gained a locale for which the effective version has no body.

The second is the drift `effectiveVersion` re-checks for on purpose, and §5.2 requires it to surface
rather than leave a requester on an "unavailable" page with nobody told. **A1's tile is that
surface.**

So the reading is:

> A live grant is *blocked* when it carries a `required` requirement row whose template has no
> `effectiveVersion(db, templateId, locales)` under the **currently enabled** locale set.

Three properties this must keep:

- It calls `effectiveVersion` — the same predicate the gated download path reaches through
  `validAcceptance`. A second, similar predicate would eventually disagree with the download, and the
  badge would lie in whichever direction was cheaper to compute.
- It passes the **live** `getConfig().locales`, never a value snapshotted onto the grant. Drift is the
  condition being detected; a snapshot cannot see it.
- It is one check per distinct required template among live grants, not one per grant. Templates are
  few, so an operator's most-loaded page pays two queries and a handful of small ones.

**Amended in phase 4: the reading is restricted to *live* grants, which is what the sentence above
always said and what the implementation did not do.** `blockedGrants` filtered on the requirement
row alone, so it reported every grant with a broken requirement — revoked and lapsed ones included.
Live is now expressed in SQL as `grantState`'s two live branches: not revoked, and either still
running (`expires_at > now`) or still inside the window to accept (`expires_at IS NULL AND
acceptance_due_at > now`).

Three answers changed for a revoked or lapsed grant, and all three are one function's callers, which
is why the fix is one function: the Overview's blocked tile no longer counts work nobody can do, its
attention row no longer lists it, and A4's badge no longer reads "Blocked" over a revocation date —
on a screen that gets printed into audit packs.

The signature is `blockedGrants(db, locales, now = new Date())`. `now` is a parameter for the same
reason `locales` is: a test moves the clock rather than the data, and the caller that wants "as of
this render" says so.

---

## 5. The table layer

`DataTable` is the single funnel for **16 call sites**: 15 admin pages and `(portal)/subprocessors`.
Replacing its internals with TanStack therefore upgrades every list at once, which is the motive.

### 5.1 Three properties adoption must not break

**No-JS rendering.** The table instance is constructed in the component script, which runs during
SSR, so `getRowModel()` produces rows in the server HTML and an operator without JavaScript gets the
full, unsorted list — exactly what they get today. Interactive *sorting* requires JS, but so does
today's filter box; this is not a new dependency, and it must not become one for *rendering*.

**The audit log stays keyset-paginated.** `/admin/audit` is server-filtered and paginated on `seq`,
never OFFSET. It adopts TanStack with `manualPagination`, `manualFiltering` and `manualSorting`, so
the library is a rendering and column-model layer there and nothing more. This is written here in
full because the natural next edit — switching on `getPaginationRowModel` — silently pulls 1,204
events into the payload and looks like an improvement.

**A9's column shedding stays CSS.** Column visibility in TanStack is JS state; driven from there, a
no-JS narrow viewport gets every column and a horizontally broken table. Instead the breakpoint lives
in the column's TanStack `meta`, and `DataTable` emits it as a class. Configuration in one place,
behaviour still free of hydration.

**Amended in phase 4: `hideBelow` stayed on the `AdminColumn`, not in TanStack's `columnMeta`.**
`columnMeta` is declared once per table through module augmentation, so it cannot carry a row-typed
`cell` snippet — and splitting one column's properties across two declarations to move a single
string buys nothing. The rule above is untouched and is the reason: the breakpoint is still a class,
never column visibility.

For the same reason, **segment pill counts are server-computed** (§6.2) rather than TanStack faceted
counts: faceted counts exist only once JS runs, and the mockups draw those numbers as part of the
page.

### 5.2 Migration shape

Phase 1 swaps the internals while **keeping the current props** — `columns`, `searchText`, the
`cell` snippet, `testIdPrefix`. All 16 call sites keep working unchanged and the e2e suite stays
green as the net for the swap. New capability arrives as opt-in props.

Then, as each screen is rebuilt in phases 4 and 5, it moves to real per-column `ColumnDef`s with
sorting and `meta`, replacing that page's one large `{#if key === '…'}` chain. No screen is rewritten
twice, and the interim API is a superset of today's rather than a parallel one.

**Amended in phase 4, on what a per-column def actually carries and when sorting arrived.** A column
declares its own `cell` snippet as an `AdminColumn<Row>` field, and the snippet is declared in the
page's **template**, not its `<script>`: a snippet declared in markup is not in scope inside the
script block, so the column list is built in the markup beside the snippets it names. That replaced
each page's `{#if key === '…'}` chain exactly as planned.

**Sorting arrived with them, in phase 4 rather than phase 5, by the repository owner's decision.**
`TABLE_FEATURES` gains row sorting, and its comment saying sorting is deliberately absent is false
and has been replaced. A column opts in by declaring `sortValue`, which *is* its TanStack accessor —
which is why `getColumnCanGlobalFilter` had to be pinned to the first column explicitly: table-core's
own `!!column.accessorFn` gate stopped restricting eligibility once more than one column had an
accessor. Sorting is client state, like the filter box: an operator with no JavaScript gets the
server's order, which every screen chooses deliberately (§5.1).

`(portal)/subprocessors` **does not** adopt TanStack. It is a cookie-free, cacheable public page
listing a handful of rows with no sorting requirement; a table engine buys it nothing and adds JS to
the one surface whose pitch is that it does nothing clever. It keeps a thin presentational table.

### 5.3 New behaviour in `DataTable`

1. **Segments** — an optional segmented filter above the table, each pill carrying a count.
2. **Filtered-empty, distinct from empty.** Today any zero-row table renders one `EmptyState` in a
   `colspan`. A10 separates them: no data at all gets the full empty state (icon, title, body,
   secondary action), while *no rows match the filter* keeps the table header and renders one row
   reading "No requests match `acme` — clear search". A10's reason is the specification: *keeping the
   header says the columns still exist and the list is not broken.*
3. **Problem sub-rows** — an optional per-row snippet rendered as a full-width row directly beneath
   its own row. A4: *a problem that stops a grant working gets its own full-width row directly under
   the grant it belongs to — never a red sentence squeezed into a cell.* "Per-row" needs a second
   prop: a snippet cannot be asked whether it would render anything, so `hasProblem(row)` says which
   rows get the sub-row. Without it the `problem` prop puts an empty bordered row under every row.
4. **Optional search box** — A1 embeds a table with no filter; A5 filters server-side.

**Test-id trap, recorded before any code exists.** `DataTable` composes row ids as
`{testIdPrefix}-{row.id}` with no `-row-` segment. The problem sub-row is a second `<tr>` for the
same record; inheriting that id makes every existing row assertion a strict-mode violation across
four spec files. It is `{testIdPrefix}-{row.id}-problem`.

Everything else the component emits composes from `testIdPrefix` for the same reason: the
filtered-empty row is `{testIdPrefix}-no-matches` and each segment pill is
`{testIdPrefix}-segment-{value}`. A1's Overview embeds a table beside the page's own, at which point
an unprefixed id is a Playwright strict-mode violation.

---

## 6. Primitives

A10 is a complete inventory, so this is mostly deltas.

### 6.1 Changed

- **`Button`** — the four variants exist. They gain pressed states and A10's rule: *destructive is
  outlined until pressed*, filling dark red only on `:active`, **so it can never be hit by muscle
  memory aimed at a filled button**. Disabled becomes a muted fill rather than `opacity-50`. Icons
  need no prop; the class list is already `inline-flex items-center gap-1.5`.
  It also emits `data-variant`, which §11 turns into an assertion.
- **`Badge`** — gains an optional icon, and with it A10's rule: every non-neutral badge carries a
  glyph, *because these screens get printed into audit packs in monochrome and because amber and red
  converge under deuteranopia*. `Active` and `Pending` keep a dot rather than a glyph, deliberately:
  they are the highest-frequency states, and a dot reads as "a light is on" rather than as an
  assertion.
- **Status maps** — A10 shows fifteen states across four domains. They do **not** become one
  `StatusBadge` over a union of everything. Each domain keeps a thin component over `Badge` holding
  an exhaustive `Record`, as `GrantStateBadge` already does — that exhaustiveness is what makes a
  sixteenth state a compile error instead of a raw enum string rendering in a neutral pill on
  whichever screen was forgotten. So: `GrantStateBadge` (extended with `blocked`),
  `RequestStateBadge`, `ContentStateBadge`.
- **`Input` / `Field`** — `Input` gains `mono` for A10's "compared, not read" column (dates, slugs,
  hex, priorities). `Field`'s error line gains the warning glyph A10 draws beside "Not a valid
  domain".
- **`EmptyState`** — gains an optional icon and title, for the full "No requests yet" treatment.
- **`LocaleTabs`** — gains the per-locale completeness annotation A6 and A10 show: `English · en`
  with a check, `Deutsch · de` with "2 fields missing", `Français · fr` with "empty". Its existing
  guarantee is untouched and is load-bearing for A6: every pane stays mounted, because *with one form
  spanning every locale, an unmounted pane posts no fields at all and saving would blank the locales
  nobody had opened.*
- **`ScopeSummary`** — gains its leading layers icon and an optional `Change` action.

### 6.2 New

- **`Notice`** — the tinted full-width block in three tones, with icon, title, body and optional
  action link. The workhorse of the redesign: A1's needs-attention rows, A4's blocked sub-row, A6's
  untranslated banner, A8's secret reveal. Its three glyphs are `Info` / `TriangleAlert` /
  `OctagonAlert`: circle, triangle and octagon, so the tones separate in monochrome under the same
  rationale A10 gives for badge glyphs. `CircleCheck` is excluded — it already means "complete /
  published / on file" elsewhere in the console.
- **`SegmentedFilter`** — the pill group with counts. Rendered as **links carrying a query
  parameter**, not client state, so a filtered view is shareable, survives a reload, and renders
  without JS. Counts come from the server (§5.1).
- **`StatCard`** — A1's four tiles, in tones neutral / accent-filled / warn / danger, each with a
  label, a number, a sub-line and an optional link.

The removable group chips on A6 (`Auditors ×`, `+ Add`) stay markup in the document editor. They
appear on one screen, and A10 files them under "filters, tabs, chips" as an instance rather than a
component.

---

## 7. Chrome

### 7.1 Sidebar

Groups change identity: `access` → **WORK** (Overview joins it), `content` unchanged,
`integrations` → **DATA** (Integrations, Labels, Facts), API tokens moves into **SETTINGS**, and the
`audit` group dissolves — Audit log becomes the last SETTINGS entry, which is where A1 puts it.

`AdminSection` gains `icon`. Requests gains a count badge — the same shape as the `auditSinkBacklog`
the layout load already fetches, so it is one more query rather than a new mechanism. It counts the
two statuses that mean a person still has to act (`pending`, `info_requested`) and is hidden at zero;
the predicate is exported as `OPEN_REQUEST_STATUSES` because §8.1's "Waiting for a decision" tile
counts the same thing, and two definitions of one idea would disagree in public.

**Amended in phase 2, on two points this section left open.**

**Insights joins DATA.** This section named DATA's members as Integrations, Labels and Facts and
never placed Insights, though §7.2's count only works with it somewhere. The consequence to record:
DATA's other three are admin-only and Insights is not, so an approver now sees a DATA group holding
Insights alone, where before they saw no such group. Not a disclosure — the page is genuinely theirs
— but new.

**Overview arrives in phase 3, with the screen under it.** The entry belongs in WORK as drafted, but
the screen behind it is §8, which §12 schedules for phase 3, and phase 2 made `/admin` a redirect to
`/admin/insights` (§9.8). An entry pointing at a redirect to its own neighbour is worse than no
entry. Phase 2 therefore seats **20** entries; phase 3 makes it 21.

Role filtering is unchanged, **including** the rule that a group whose every entry is filtered out
renders nothing at all, so an "Integrations" heading never discloses the shape of what an approver is
refused. The group label stays a `<p>` with `aria-labelledby`, not a heading: the DATA group's label
and the Integrations page's own `<h1>` would otherwise be two same-named accessible headings, which
`admin-integrations.spec.ts` caught once already.

The org block becomes two lines ("Trust Center" over the organisation name). The footer keeps email,
role and sign-out; `staff-email`, `staff-role` and `sign-out` keep their test ids.

### 7.2 The nav scrolls, deliberately

Today's sidebar seats 19 entries at 1440×900 with about three pixels of slack. The obvious fix was
tried once and measured 674 against 671, and `admin-audit.spec.ts` asserts `scrollHeight <= height`
rather than trusting arithmetic. This redesign adds Overview and Insights: **21 entries**, with icons
and with German labels that run longer (A9) — 20 of them in phase 2, per §7.1.

That is not a rhythm problem to tune; it is a structural ceiling. So the nav region scrolls while the
org block and the user block stay **pinned**, with a visible affordance — an always-painted scrollbar
— so it never reads as a dead end. macOS overlay scrollbars show nothing until a gesture starts,
which is precisely how two entries hid below the fold the first time.

**Amended in phase 2: the scrollbar alone, and deliberately no fade.** An earlier draft of this
section asked for both. The scrollbar is the direct fix for the failure this section itself names. A
*static* fade lies at the end of the list, saying "more below" when there is not; an honest one needs
either `animation-timeline: scroll()`, which this suite exercises in Chromium only, or a scroll
listener in the layout for the sake of a decoration. Neither is worth it beside a scrollbar that is
always painted.

**This replaces an invariant that cost a day to establish, so the replacement is explicit.** The
assertion changes from "nothing scrolls" to: the nav scrolls, the header and footer do not move when
it does, and the last entry is reachable. The test carries a comment saying what it replaced and why,
or a future reader will "fix" it back.

**Amended in phase 6: A1 seats twenty entries and the console has twenty-one.** The figure's
sidebar carries no Insights entry — the route §9.8 adds — and at 900px the build's last two, API
tokens and Audit log, sit below the fold. Neither is a defect. This section already accepts a
scrolling nav, and a figure drawn before a route existed cannot show it; what the comparison
confirms is the reason the scroll is here, which is that the console outgrew the frame it was drawn
in.

### 7.3 Top bar

New. It carries the breadcrumb — `Matchory GmbH / Requests / req_01J7Q9` — and, on the right, the
**theme control moved out of the sidebar footer** (which is the space A1's mockup leaves empty, and
what makes 21 nav entries survivable at all). The `theme-light` / `theme-dark` / `theme-system` test
ids move with it unchanged, as does the `returnTo` hidden input — which carries `search` as well as
`pathname`, because `/admin/audit` holds its filter in the query string and returning to the bare
path silently cleared an auditor's work.

**Where the record segment comes from, settled in phase 2: `page.data.breadcrumb`**, a plain string a
route's `load` returns. This section drew the three segments without saying what supplied the last
one, and no admin page sets a `<title>`, so there was no existing mechanism to reuse. The layout
derives what it can itself — the organisation from branding, the section from `ADMIN_SECTIONS` and
`isSectionActive` — and appends a third only where a route offers one. Twelve detail routes do, each
returning the same string its own `<h1>` shows, so the bar and the heading cannot disagree. A route
with no `ADMIN_SECTIONS` entry (`/admin/companies/[domain]`, `/admin/_states`) consequently shows the
organisation and the record with nothing between them. A context setter was rejected: the layout
renders before its children, so it would need a store plus a hydration-safe initial value, and gets
either a flash or a mismatch wrong. The type is declared as `App.PageData.breadcrumb` rather than
asserted at the read, so a route returning the wrong shape fails `pnpm check` instead of rendering.

**Amended in phase 6, on what this bar carries that no figure draws — and what every figure draws
that it does not.** A1 puts a breadcrumb, a global search field, *"Last sign-in 4 Sep, 16:20"* and a
notification bell here. The console has the breadcrumb and none of the other three: all three are
`REDESIGN-DEFERRED-SURFACES`, deliberate since phase 1, and phase 6 confirmed them against the figure
rather than filing them again. In their place sits the Light / Dark / System control, which appears
in no figure at all — it moved out of the sidebar footer for the reason given above, and the empty
right-hand bar A1 draws is what made room for it. The two readings are one reading: this bar holds
what the console has, not what the figure planned for it.

### 7.4 Narrow viewport (A9)

The existing mechanism already matches the mockup and is kept: one set of markup reflowed by CSS into
a horizontally scrolling strip, not a disclosure. A `<details>` cannot be forced open by CSS at wide
viewports, so honouring one means two copies of the nav; a JS drawer either renders collapsed on the
server, leaving a no-JS operator with no navigation, or renders open and visibly collapses on
hydration.

What A9 adds is column shedding — *"the columns Firma and Erteilt move into the detail view"* — via
§5.1's CSS mechanism.

**Phase 2 found that there is no detail view to move them into.** `/admin/grants` has a list and a
`new` form; no grant detail route exists, and §9.3 does not add one. Below `md` the two columns are
therefore shed and not shown anywhere — `expiresAt`, the date an operator acts on, stays. Recorded as
`GRANT-DETAIL-MISSING` rather than resolved here, because a new route is A4's business, not chrome's.

**Phase 4 built it, and this promise is kept.** `/admin/grants/[id]` exists, and the columns shed
below `md` — Firma and Erteilt — are shown there, alongside what the list cannot hold: the term, the
acceptance deadline, the requirement set with each agreement's disposition, and §4's blocked reading
in full. It is **read-only** by design: revocation stays on the list, where the one write path and
its frozen `grant-revoke-{id}` id already are. A reader looking for a revoke button here should not
find one and should not file it as missing.

Every new string lands in `messages/en.json` and `messages/de.json` together. A9 supplies German for
several of them.

**Amended in phase 6: the operator moves into the top bar below `lg`.** A9 draws a circular initials
avatar there and no user block in the strip; the build reflowed the sidebar's pinned footer into a
third full-width row between the nav strip and the content — a row spent on something that is not
navigation. The avatar is accompanied by Sign out rather than by a menu, because a menu needs
JavaScript and this is the only way out of the console on a narrow screen. Exactly one of the two
blocks renders at any width, which `admin-primitives.spec.ts` now asserts at both.

---

## 8. Overview (A1)

New module `src/lib/server/admin/overview.ts`, beside the existing `actions.ts`. One `load`,
everything in a `Promise.all`.

**Amended in phase 6: the page description says what this screen can answer.** A1's reads *"…and
what changed since you last looked"*, which is a promise nothing behind this page can keep — there is
no per-operator read model, and "since you last looked" is the same last-sign-in surface
`REDESIGN-DEFERRED-SURFACES` holds. The shipped sentence ends *"…and whether the portal is current"*,
which is what §8.3's block actually reports.

### 8.1 The four tiles

| Tile | Number | Sub-line |
| --- | --- | --- |
| Waiting for a decision | open requests (`pending` + `info_requested`) | age of the oldest |
| Active grants | live count | net change over 30 days (created minus ended in window) |
| Expiring in 7 days | count | nearest two by name |
| Blocked grants | §4's derivation | "Agreement will not render" |

"Active grants" reuses the analytics window helper.

**Amended in phase 3, on three points this section left open.**

**"Ended in the window" is revoked or expired inside it.** A grant leaves the
live set two ways and both count; one revoked *and* expired inside the window
counts once, by the revocation, because that is the event that ended it.

**The waiting number is read twice, on purpose.** The sidebar's badge takes it
from a per-replica memo (B1 §4.2); this tile reads it live, because a screen
whose whole subject is what needs attention should not headline a stale figure.
The two can therefore disagree on the Overview itself for up to a window: the
layout load and the page load run in parallel, so neither can warm the other,
and that is accepted rather than engineered around.

The window is **five seconds, not `BACKLOG_CACHE_MS`'s minute**, and the
difference is the point. The sink's minute is justified by what it measures — a
stuck sink is a condition measured in hours. A request queue is not, and what
the memo has to remove is the burst: an operator crossing six screens in ten
seconds paying six identical counts. Five seconds removes that. A minute also
turned out to exceed the whole e2e run, so a count taken before a spec seeded
its fixture never expired and the badge's assertion passed alone while failing
in the suite — an order-dependent test, found by running the gate rather than
by reading the diff.

**The predicate is exported, not inlined.** `OPEN_REQUEST_STATUSES` and
`openRequestSummary` are shared by the badge and this tile for the reason §4
gives about effectiveness: two implementations of one idea eventually disagree,
and here they would disagree in public — a badge saying 3 above a tile saying 4.

**"Expiring in 7 days" needs a query of its own**, and this is worth stating because the obvious
assumption is wrong: `expiry.ts` owns no reusable "expiring soon" selector. `sendExpiryReminders`
computes that set *inside* a mail-sending function, filtered by `expiry_reminder_sent_at IS NULL` —
so calling it would both send mail and, worse, under-report, because a grant already reminded about
is exactly the one it omits. What the tile needs is the predicate, not the function. The predicate
(a live grant whose `expires_at` falls within the window) is extracted so the tile and the reminder
job cannot drift into disagreeing about what "expiring" means — the same discipline §4 applies to
effectiveness.

### 8.2 Needs attention is a registry

A registry of independent checks, shaped like `JOBS`: each returns zero or more items carrying a
severity, a title, a detail line and an action link. The panel ranks by severity, shows the top two,
and collapses the rest into A1's "1 more — two grants expire within 7 days". Adding a check is one
array entry.

The three checks are the three A1 draws — blocked grants, audit-sink backlog, near expiry — and no
more. The audit sink earns its place for the reason §9 and §10 give: its failure mode is that the
compliance record quietly stops leaving the box, and on a deployment with no metrics collector
nothing else would say so.

The empty state is A1's own line: *nothing here means nothing is blocked.*

**Amended in phase 3: a check returns a message key and its parameters, never a
rendered string.** This section says "a title and a detail line" without saying
who renders them. A server module calling `m.*()` renders in whatever locale the
AsyncLocalStorage holds, which for a module reached outside a request's layout
is the base locale — so a German console would have shown English rows in the
one panel that exists to say something is wrong. `AttentionItem` is a
discriminated union on `kind`; the page translates, and the registry decides
what is worth saying. The severity ranking lives with the registry too, so its
order and the panel's "top two" cannot disagree about what top means.

### 8.3 Portal & delivery

The latest content publish for its timestamp, the sink rows for Behind/Current, and a
translation-completeness count.

**Amended in phase 3: there is no `portal.published` action, and there will not
be one.** An earlier draft of this section named it. `resolveMetaAction`
composes `${type}.published` per content type — `document.published`,
`answer.published` — and nothing writes a portal-wide event. Inventing one would
mean a second audit row on every content publish, permanently, for a timestamp
already derivable, so the panel reads the newest event whose action ends in
`.published`. Action names are permanent once written, which is what makes the
suffix safe to match on.

The seven translated types the completeness count covers are `document`,
`control`, `certification`, `subprocessor`, `answer`, `update_post` and
`nda_template` — the six the CONTENT group edits plus agreements, which sits
under WORK but is translated content published the same way. They are listed
explicitly in the code rather than derived from the schema, because walking
every `*Translation` export would silently start counting `document_category`
and `control_group`, which are groupings nobody publishes.

That last is the only item with real query cost — naively one query per content type across seven
types, on the page an operator hits most. It goes as a single `UNION ALL` of counts. If it still
appears on the hot-path list afterwards, it is the first thing here to cache.

### 8.4 The embedded table

`DataTable` with segments, no search box, capped at the newest few, with A1's "All requests →".

**Amended in phase 3: the segments are links carrying `?requests=`, and they
filter only this table.** `SegmentedFilter`'s own contract settles where the
state lives — links carrying a query parameter, so the view is shareable,
survives a reload and renders with no JavaScript — and §11 asserts exactly that.
The parameter is named rather than bare because this page will grow a second
filtered list; an unknown value falls back to `pending` rather than erroring,
since a typo in a shared link must not take down the console's front door.

`segments`, `activeSegment` and `search` are `DataTable`'s own props, built in
phase 1 for this table. `searchText` became optional in the same phase: it is
meaningless under `search={false}`, and this is the call site that flag exists
for.

**Amended in phase 6: the bar moves inside the panel, and the way out moves into it.** A1 draws the
segments, the row count and *"All requests →"* on **one line inside the card**, above the column
heads; the build stacked the pills above the card with the link on a line of its own. `DataTable`
grows an `embedded` flag and an `aside` snippet for it, both opt-in and both false-by-default,
because A2 and A4 draw the opposite for their own lists — their pills and search belong above the
card, and one table having a figure inside one is not a reason to move five.

### 8.5 Two readings the mockups leave ambiguous

1. **A1 and A2 disagree with themselves.** Both show a Pending count of 4, but the four rows listed
   include `t.berg@reifenhauser.example` badged *Auto-approved* — a decided request, not a waiting
   one. Resolution: **open** requests (`pending` + `info_requested`) are both the tile's number and
   the Pending segment's number; auto-approved rows sit under Decided, where A2's own subtitle puts
   them ("including the ones an access rule decided without you").
2. **`info_requested` waits on the requester, not on the operator.** A3's "Send a question" is
   labelled *stays pending*, so it stays in the open set — but it gets its own badge in the list, so
   each row says which side the ball is on.

3. **A2's "Withdrawn" badge has nothing behind it.** `ACCESS_REQUEST_STATUSES` is
   `unverified | pending | info_requested | approved | denied`, and `withdraw` appears nowhere in
   `src/`, `messages/` or any spec. A2 draws a state the system cannot produce. It is therefore
   **not implemented**: `RequestStateBadge` covers the five real statuses plus the derived
   `auto_approved`, and nothing renders "Withdrawn". Giving a requester a way to withdraw is a
   product decision with a migration, a public route and an audit action behind it — a phase of its
   own, filed in the backlog with the other deferred items (§12), not smuggled in as a badge.

4. **"Auto-approved" is derived, and the derivation is already load-bearing.** `verify.ts`'s rule
   path sets `decidedAt` but never `decidedByStaffId`; a staff decision sets both. So a decided
   request with a null `decided_by_staff_id` is exactly one a rule decided, which covers A2's
   auto-approved *and* rule-denied rows without a new column. The **rule's name** is a separate
   question: it is not stored on the request, so it can only come from the decision's audit event
   meta (§9.1).

---

## 9. Screens

### 9.1 Requests (A2)

`SegmentedFilter` (Pending / Decided / All) on a query parameter; the `DataTable` search kept;
`RequestStateBadge` with the age-driven variant — *a pending request turns amber once it has waited
more than one working day.*

Auto-approved rows name their rule beneath, *so nobody has to open the request to learn why no human
did.* **The rule name comes from the decision's audit meta, not from re-evaluating rules now** — a
rule edited since would otherwise be misattributed, and the row would assert something false about a
decision already taken.

"Export as CSV" reuses the audit export's writer, and therefore inherits its formula-injection
hardening (commit `a87c406`).

**Amended in phase 4, on three points this section left open.**

**The parameter is `?segment=`, and the parser is `parseRequestSegment`.** This screen's segments are
the page's whole subject, so the parameter is bare; the Overview keeps `?requests=` because it
namespaces one list among several on a page that will grow another (§8.4). The parser was renamed
from `parseSegment` when the grants list gained segments of its own: two parsers over two
vocabularies must not share one name.

**The rule beneath an auto-decided row is read from the ledger, in two halves.** Its **id** comes
from the decision's `access_request.*` audit event — the fact of which rule decided, frozen at the
decision — and its **pattern** is read from the rule row as it stands today, because a pattern is
what an operator recognises. A rule deleted since reads as *deleted*, not as nothing: an auto-decided
row with no rule beneath it would look like a bug in the derivation rather than like configuration
that moved on.

**The CSV export logs `request_export.generated`,** carrying `segment` and `rowCount` and never the
rows — every row holds a requester's address and name, which §10 confines to `ip`/`ua`/`actor_id`.
It is gated on **any signed-in staff member**, not on an admin: this file carries what the queue
already shows an approver on screen, so an admin-only gate would protect nothing (the audit export
differs because its log carries every actor's IP). It publishes `decided_by` as `staff` or `rule` —
the derivation §8.5.4 already relies on — and not the rule's pattern, which stays on screen. The
writer moved to `$lib/server/csv.ts` so that two routes share one implementation of the
formula-injection rule; a second route reaching across route folders for it is how one copy becomes
two.

**Amended in phase 6: the page description keeps the exclusion rather than A2's clause.** A2's reads
*"Everything a requester asked for — including the ones an access rule decided without you"*; the
shipped one reads *"Verified access requests. Unconfirmed requests do not appear here."* The
exclusion stands because it is a fact about this list that nothing else on the screen states — an
operator counting requests against the portal's own numbers has no other way to learn it — and A2's
clause is carried by the rows instead, where an auto-decided row names the rule that decided it.

### 9.2 Request detail (A3)

Layout only: the one-form-three-submits pattern A3 describes **already exists** as `?/approve`,
`?/deny`, `?/requestInfo` with `formaction`. The work is the right rail with its three labelled
blocks, restating Deny as `danger` (it is `secondary` today, and A10 wants destructive outlined), and
the "This requester before" panel — a short keyset read of that requester's audit events, read-only,
linking to the existing company page.

Approve stays the page's only filled button, which satisfies §11's assertion for free.

**One correction to A3's annotation.** With a single form, Enter submits the first submit button in
DOM order *wherever* the cursor is — not only inside the approve block. The property holds because
Approve is first; a comment says so, since reordering the rail for visual reasons would silently move
what Enter does.

**Amended in phase 4, on what went into which block.** The **term field** moved into the Approve
block, because it is the input that block's button consumes. The **reason textarea stayed in the main
column**: it is posted whichever of the three submits fires, and the approval mail renders it too, so
filing it under Deny would say something false about it. Each rail block carries a one-line hint
under its heading — Deny says the reason reaches the requester, Request info says the request stays
open and the follow-up happens outside this system. Deny is `danger`, and Approve is still the page's
only filled button, which is what §11 asserts.

The "This requester before" panel is keyed on the **actor**, not on the request — which is both what
the panel is about and why a purged requester's history correctly comes back empty: pseudonymised
events no longer carry an actor id. The load **projects** it to an id, a date and an action name
rather than returning `queryEvents`' whole rows: a load's return value is serialised to the browser
whether a component reads it or not, and those rows carry this requester's `ip` and `ua`.

**Amended in phase 6: the header is a sentence of provenance.** A3 draws *Received 5 Sep 09:12 ·
email verified 5 Sep 09:14 · waiting 2 d 4 h · no matching access rule, so it came to review*, where
the build drew a name, a company and a date. Each clause answers something an approver asks before
deciding, and the last one answers why the request reached a human at all.

**Two of the four facts are in no column, and both are in the event verification wrote.** That
transaction records `access_request.<status>` with the requester as actor and the rule that won in
`meta.ruleId` — so the event's timestamp *is* the verification time, and a null `ruleId` *is* "no
rule matched". `requestArrival` reads it, beside `rulesThatDecided`, which answers the same kind of
question about a decision and for the same reason: rules are editable and deletable, so
re-evaluating them now would answer a different question than "how did this get here". The name and
the company move into the definition list below rather than off the page, because A3 carries them in
its "What was asked for" block and that block is `REDESIGN-STRUCTURAL-GAPS`.

### 9.3 Grants (A4)

`SegmentedFilter`; `GrantStateBadge` extended with `blocked`; §5.3's problem sub-row; revoked rows
kept visible and struck through with their time and reason under the badge. Revoked rows staying
visible matters for a console whose screens get printed into audit packs.

**Amended in phase 4: "and reason" comes out.** No revocation reason is recorded anywhere —
`revokeGrant` writes `revoked_at` and `revoked_by_staff_id`, the revoke form posts a grant id, and
`access_grant.revoked` declares no meta keys — and none was invented. The struck-through row and the
detail view both carry the revocation **date**. Inventing the reason would have meant either a
migration this phase does not need or 500 characters of operator free text in a column that can never
be corrected or redacted, which is the hazard `access_rule.*`'s `note` already taught this codebase.

**The segments are Live / Blocked / All, defaulting to All.** This section asked for a
`SegmentedFilter` without naming its segments. All is the resting state, and that is a decision
rather than a fallback: this screen's stated property is that revoked rows stay visible. Live and
Blocked are the filters an operator reaches for. They are **not a partition** — a blocked grant is
live, which is what makes it worth reporting, so it appears under both and its badge reads `blocked`
in either.

**`blocked` takes the octagon,** not the triangle. A blocked row draws its badge directly above a
`danger` `Notice` saying the same thing, and two shapes for one meaning is what
`NOTICE-GLYPH-COLLISION` was about. The rule that settles it: **tone decides the shape.**

**Amended in phase 6, and the paragraph above is superseded on its first sentence.** A4 names the
segments this section asked for and never specified: **Active 38 · Expiring soon 2 · Ended 104 · All
142**, corroborated in German by A9 (`Aktiv · Läuft bald ab · Beendet`). That vocabulary shipped in
`4782716`; *Blocked* went with it, because a blocked grant is live and therefore already under
Active, carries its own badge, gets its own sub-row and is counted in a tile of its own — a filter
was a fourth way to say the same thing. **All still rests**, against A4's highlighted *Active* pill,
because the figure contradicts itself there: under that pill it lists a revoked row and a blocked one
and labels the set "6 of 142 shown", which is its *All* count. The reason phase 4 gave for All also
still holds — revoked rows stay visible, *because a console's screens get printed into audit packs* —
and resting on Active would make a just-revoked row vanish from the list it was revoked on.

**Two differences from A4 where the console is right.** A4 gives this page no primary action and the
build has a filled **Invite**; the invitation produces a grant and no request, so this list is where
an operator who wants to hand out access without being asked looks for it, and it is this page's one
filled button (§11). And A4 draws no sort glyphs on the column headers, which the build has on every
sortable column: sorting was brought forward from phase 5 by the repository owner's decision (§12),
so the figure predates the feature rather than declining it.

### 9.4 Audit log (A5)

Already server-filtered and keyset-paginated, so: 32px dense rows, per-action colour coding, and an
expandable JSON pane per row with "Copy JSON" and A5's line *this record is immutable, copying it is
the only action available.*

The expander is `<details>`, so it works with no JavaScript. The copy button is the only JS on the
page and degrades to a selectable `<pre>`. Cursor display and Newer/Older keep their contract.
`manualPagination` per §5.1.

**Amended in phase 5, three ways.**

**"Per-action colour coding" names no scheme; the tone is decided by the action's verb.** `META_KEYS`
declares **91 actions across 28 subject families and 31 distinct verbs**, so a hue per family needs 28
hues the token layer does not have and a grouping nothing in the codebase defines. The verbs cluster
instead — 23 `updated`, 15 `created`, 14 `deleted`, 7 `published` — and answer the question an auditor
scanning a ledger is actually asking, which is *what happened*, not *to what*. Four tone groups
(`src/lib/admin/audit-tone.ts`): **ok** for what came into being, was granted or succeeded; **danger**
for what was removed, refused or failed; **info** for the two verbs where data left the box as a file
(`downloaded`, `generated`), because "who exported what" is the question those rows exist to answer;
**neutral** for the routine bulk, which must stay quiet or the other three stop being visible.

Two choices inside those groups are deliberate rather than incidental. `archived` and `retired` sit
with the deletions because both take something out of service and A6 draws take-down as a danger block
— one word, one tone, across two screens. And **`warn` is unused**: amber here would have to mean
"needs attention", and nothing in an immutable ledger does, which is A5's own line.

An unrecognised action falls back to neutral, and that fallback is **load-bearing rather than
defensive**: `audit_event` is append-only and never pruned, so it holds rows written by every version
that ever ran, including actions a later release stopped declaring. The ledger renders them.

**Sorting on this screen sorts the page, not the table.** A header click reorders the hundred rows in
the payload and nothing more — which is the honest reading of `manualPagination`, not a shortfall
against it. Wiring the sort to the query string would be a server-sort feature, and `queryEvents`
orders by `seq` deliberately.

**"Newer/Older keep their contract" overstates what exists, and phase 5 did not invent the
difference.** Only Older was ever built: `AuditFilter` takes `beforeSeq` and nothing else. Filed as
`AUDIT-NO-NEWER`, on §8.5.3's precedent — a layout phase is the wrong place to add behaviour that
needs its own test surface.

**Amended in phase 6, on the chrome the tone map rides in.** "Per-action colour coding" was built as
a filled `Badge`; A5 draws **bare coloured monospace** — `grant.revoked` in red, on the row's own
ground. The tone map above is unchanged and the container is now the figure's. The glyphs went with
the container, and A10's rule that put them there survives intact: a badge's whole content is a state
word whose meaning colour carries, whereas `grant.revoked` says what happened with no colour at all,
so here the tone is a scanning aid over a ledger rather than the reading itself. `data-tone` outlives
the badge, because §11 reads the tone off the attribute rather than off a class name.

**Two more, both about what a 32px row can hold.** The ACTOR cell renders the word alone —
`staff`, `rule`, `requester`, `system` — where the build put a raw uuid on a second line under every
row; it stays in the copied record and in the row's search text, so nothing that could be looked up
is lost. And **the export is a page-header action**, where A5 draws it, not a control inside the
filter bar; the cap line stays in the bar, beside the filter the export inherits. The subject cell was
the same defect unfixed and was the one thing keeping these rows off 32px;
`AUDIT-SUBJECT-UNREADABLE` is the phase that fixed it, and the amendment below is what it decided.

**Amended in phase 6 a second time, on the row's disclosure and on the two things beside it.**

**The disclosure is a chevron at the left of the row, opening a full-width sub-row** — A5's shape,
where the build had a trailing DETAILS column. It is `DataTable`'s `expand` snippet, and it is
revealed by **CSS** (`tr:has(details[open]) + tr`) rather than by client state: §5.1 allows
interaction to need JavaScript but not *rendering*, and an operator without it would otherwise lose
the meta JSON entirely. CSS has no previous-sibling combinator, so the rule is written from the data
row outward — which is why the arbitrary variant sits on the `<tr>` above rather than on the row it
shows.

**The second search box comes out.** A5's filter bar is one row and there is no box beside it, and
that is also the honest shape: this log is server-filtered and keyset-paginated, so a client-side
box narrows the hundred rows in the payload while looking like it searches every matching event.
`tests/e2e/admin-primitives.spec.ts`'s filtered-empty case moved to `/admin/labels`, seeding the one
row it needs, because the audit log was the table it used for having rows by construction.

**A5's match count does not arrive with the rest, and that is deliberate.** *"1,204 events match your
filter"* is a `COUNT` over a table that only grows, and the load avoids exactly that — it asks for
one row more than the page instead, which is what tells it a next page exists. The append-only
sentence beside the count is what the header gains; the number is not worth a second query on every
render of this screen, and A5's footer line (*"Showing 50 newest of 1,204 matching"*) is the same
number by another route.

**Amended after `AUDIT-SUBJECT-UNREADABLE`, on the subject cell itself — the largest single
divergence phase 6 found, and the one that was keeping these rows off the 32px this section
specifies.** A5 draws the SUBJECT column as a sentence, `l.reiter revoked s.oyelaran@zollern.example`,
where the build drew a subject *type* over a raw uuid. The sentence is now built, in full: **actor
name, verb, subject, and an optional clause**. The actor's identity appearing here is what *completes*
the phase-6 amendment above rather than contradicting it — that amendment took the uuid out of the
ACTOR cell because the row could not hold it, and A5's design is that the actor's name reappears in
the sentence. The verb being said twice, once in monospace and once in prose, is A5's own shape and is
accepted.

**The name is already in the event for 39 of the 91 actions, and reading it there is better than
joining for it.** `access_rule.*` carries `pattern`, `api_token.created` carries `name`, every content
family carries `slug`. That is the name **as it read on the day**, which is the argument
`access/attribution.ts` already makes about which rule decided a request: rules are editable and
deletable, so today's lookup answers a different question than the ledger was asked. Two more
subjects need nothing at all — `access_report.generated`'s `subject_id` *is* the company domain and
`settings.*.updated`'s is the settings key.

**So the join is confined to exactly what §10 forbids the event to hold.** Requester personal data
appears in `audit_event` only in `ip`, `ua` and `actor_id`, so a sentence naming a requester cannot
read the address out of the event and has to join for it from an id. `subject-names.ts` reads four
tables — `staff_user`, `requester`, `api_token`, `document` — plus the two that resolve through to a
requester. Nothing was added to `meta` to make this easier; doing so would put an address into a
column that can never be corrected.

**Seven probes, and none of them grows with the page.** Each is an index probe on a primary key, each
is skipped when its id set is empty, and all are issued together after `queryEvents` returns — so the
keyset on `seq` is untouched, and a page whose names are all in `meta` reaches the database not at
all. `collectIds` asks `AUDIT_SUBJECT` what each row needs rather than switching on `subject_type` a
second time, which is what makes that true by construction rather than by luck.

**An erased requester reads `erased requester`, and A5 does not draw this case.** `purgeRequester`
blanks the row rather than deleting it — `email` becomes `purged-<uuid>@invalid` — so a renderer that
joined naively would print that address into a record that can never be corrected, which is worse
than the uuid it replaced. The branch is on `purged_at` and the address is never selected on a purged
row. No date: the ledger already holds exactly one `requester.purged` row naming it, and repeating it
on every referencing row is noise in a 32px cell.

**A null `actor_id` is ambiguous between *erased* and *never identified*, by construction, and the
sentence does not pretend otherwise.** `purgeRequester` nulls the column, and an anonymous public
download writes `{type: 'requester', id: null}` — the same state. Both read as the actor-type word.
The subject side is not ambiguous, because the subject id survives erasure and `purged_at` is
readable; it is only the actor that cannot be told apart.

**The sentence is translated; the action name beside it is still not.** Neither half of
`AuditActionName`'s reasoning transfers — the sentence is a rendering rather than a permanent
identifier, and the CSV export publishes raw columns with no sentence in it, so there is no exported
string for a screen to disagree with. What travels with that decision is German word order, which is
why the templates are **per verb** rather than one `{actor} {verb} {subject}` frame; a shared frame
cannot move a verb.

**And why the German is preterite rather than the perfect.** `{actor} hat {subject} widerrufen` is the
natural translation and it was the first one written. The cell truncates, and the perfect parks the
verb exactly where truncation starts: the first German capture of this screen read *"admin0@example.
test hat die Anfrage von p.kowalski@…"* with `genehmigt` gone — the sentence naming everything except
what happened. Preterite puts the verb in second position, so it survives, and it is the better
register for a ledger besides. A legibility decision, not a stylistic one.

**The cell truncates rather than wraps, and both halves are load-bearing.** A wrapped cell is exactly
the 32px failure this amendment exists to fix; an untruncated one is wider than its column and pushes
A5's SOURCE off the end of the table, which is what the first capture showed. The full sentence is in
the `title` and the whole record is a Copy JSON away, which is A5's own line about what this screen is
for. What makes the truncation affordable is the redundancy noted at the top: the ACTION column, two
cells to the left, already says what happened.

**Two of A5's clauses are unreachable, and that is a consequence of §10 rather than an omission.**
A5 draws `— contract ended` on a revoke and `— consumer mailbox` on a deny. Both are free-text
reasons no call site records, and recording them means widening `meta` — the one thing this design
may not do. The clauses that *are* built read only keys `META_KEYS` already declares, and
`tests/unit/audit-subject.test.ts` refuses one that names a key its action does not publish, because
`applyMetaFreeze` would drop it at the write and the cell would render blank with nothing to notice.

**Document names render as the slug, not A5's translated title.** `soc2-type-ii`, not `SOC 2 Type II`.
A translated title means choosing a locale inside a ledger whose action names are deliberately
untranslated; the slug is what an auditor can grep and what the CSV holds.

**The three rails that read the same table do not inherit this, and `A6-7` stays open for that
reason rather than for want of a mechanism.** The document editor's History rail and the actor-keyed
rails on `/admin/requesters/[id]` and `/admin/requests/[id]` each fix one axis of the sentence by
context — every row on the document page is about that document, every row on a requester rail is by
that person — so the full sentence would repeat the same word down the column. A6-7 draws a different
arrangement for exactly that reason (`6 Sep 19:44 · file replaced, v4 — k.ito`, actor last, subject
dropped), and a second arrangement is a decision rather than a flag.

**The exhaustiveness pairing is `audit-tone.ts`'s, with one check it could not have.**
`AUDIT_SUBJECT` is an exhaustive `Record` over action names in `$lib/admin/**` — outside
`$lib/server/**` because a component renders it — and `tests/unit/audit-subject.test.ts` imports
`META_KEYS` to hold four lines the type system cannot see: that the two name the same 91 actions in
*both* directions, that no `meta` source or detail clause reads an undeclared key, and that no lookup
asks for a kind the resolver cannot probe. An action added to the vocabulary fails that test by name.

### 9.5 Document editor (A6)

The file panel with its replace dropzone; the right rail (Who can see it / History / a danger "Take
it down" block whose confirm checkbox names how many active grants reference the document); locale
chips with completeness counts.

The upload route's own size refusal must stay reachable, so `BODY_SIZE_LIMIT` still has to exceed the
route's limit — otherwise adapter-node's 512K default preempts the refusal the route exists to make.

**Interpretation, adopted:** A6 draws *both* locale panes stacked and visible — English complete,
Deutsch in amber beneath — not one tab at a time. Read as deliberate: translating with the source
visible is the actual task, and the panes are all mounted anyway (§6.1). The chips therefore become
status-and-anchor rather than tabs. `locale-tab-{locale}` test ids stay.

**Amended in phase 5.**

**The stacked panes are an opt-in `layout` prop, and only the document editor passes it.** The
interpretation above is right for the screen A6 draws, but `LocaleTabs` is shared by **six** editors —
documents, faq, certifications, controls, subprocessors, updates — and only this one has a mockup.
Making `stacked` the component's behaviour would silently redesign five screens nobody drew and whose
specs assert tab visibility. `layout` therefore defaults to `tabs`. The cost is one component with two
behaviours, and it is recorded here as deliberate so it does not later read as drift.

**The take-down confirmation replaces the `window.confirm()`** the delete button guarded itself with,
for two reasons. A checkbox naming the cost is a confirmation; a dialog asking "are you sure" is a
keystroke. And a JS dialog blocks Playwright's event loop entirely until a handler dismisses it, so
any spec reaching that button would have had to register one or hang — `admin-requesters.spec.ts`
carries exactly that workaround for its own screen, and nothing covered `document-delete`, which is
why nothing had hung yet.

**"Active grants" means §4-live.** An inert grant counts — its holder was invited to this document and
would lose it — and an expired or revoked one does not. That is `documentGrantCount`, which reaches
liveness through `grantIsLive` rather than through the stricter `grantConfersDocument`.

**The History block reads `subjectType: 'document'`,** so file uploads and deletions are **not** in
it: those are recorded against `document_file` with the document id in `meta`. The block is about the
document's own life — published, archived, retitled — and the file list above it already says what
files exist. It projects `{ id, at, action }` rather than returning `queryEvents`' rows, because a
load's return value is serialised to the browser whether a component reads it or not and those rows
carry `ip` and `ua` (§10, and CLAUDE.md's audit invariant).

**The visibility panel answers from tier *and* status.** The delivery route and the portal listing both
gate on `status = 'published'`, so an unpublished document's scope is not wrong, only not yet in
effect — and a freshly created document is `draft`, which makes that the ordinary reading rather than
an edge case. A `public`-tier document states itself directly instead of rendering `ScopeSummary`'s
empty-scope fallback, which would read as an assurance of restriction that is not true.

**A6 came down to one filled button** (A10): Publish, because it is the action the screen exists to
reach; the two saves and the upload are `secondary`. §11's walk reads the nav and so never checked a
detail route — that was left as it is, so the *other* detail routes are not audited in this phase, and
the e2e case added for this screen is the only thing watching it.

**Amended in phase 6, three ways, two of them against the figure.**

**A6's header has one filled `Save changes`; the console has `Publish` and `Archive`.** §11's
one-primary rule holds either way — Publish is filled and Archive is not — and the difference is that
A6 draws a document already published, where the console draws the controls that change a status
rather than the one that saves a form. The saves are `secondary` and sit with the fields they save,
which is the reading phase 5 recorded and this figure does not contradict.

**The take-down checkbox counts people; A6 counts grants.** A6's reads *"I understand 2 active grants
reference this document"* and the console's names how many people lose access. A grant is the
operator's object and a person is the consequence, and the sentence exists to state the consequence.
`documentGrantCount` is §4-live either way.

**The page is titled with the document's translated title,** with the slug in a sub-line beside the
tier and the group count (A6, fixed in phase 6 — the heading was the raw slug). A6's fourth sub-line
element, a download count, has no source: downloads are recorded only in the audit log with the
document id inside `meta`, so counting them is a jsonb scan rather than a column. It is left out
rather than approximated.

**Amended in phase 6: the file leads the screen.** A6 opens with the File panel — the current file,
its version and size, and a dashed target to replace it — then the translations. The build opened
with the metadata form and left the file panel at the foot of each locale pane, which is the reverse
of the order the screen is used in. The metadata form now follows the translations, because A6 does
not draw it at all: its tier, groups and portal order live in the visibility rail, which is
`REDESIGN-STRUCTURAL-GAPS`. The panel is **per locale** where A6 draws one, because a document's
files are per-locale in this data model and the figure does not know that.

**Amended after `DOC-TAKEDOWN-IS-DELETE`: the block takes a document *down*, and deleting it is a
second rung.** A6 draws this block as `Unpublish document` — *"removes the document from the portal
immediately… the file and its audit trail are kept"* — and the build offered a `Delete` whose own copy
said it *"deletes every stored file"*, behind the same wording and the same checkbox. Those are
different operations and only one is reversible, which is not a distinction a compliance product may
leave to whoever reads the paragraph.

**The reversible half existed and was reachable the whole time.** `Archive` was a header button
posting to `?/setStatus`, ten lines above the block that offered the delete — so this was never new
machinery, only a block pointed at the wrong action. The header's Archive folds into the block, which
already carries the grant count and the warning, so one operation has one control; `Publish` stays,
because re-publishing is the undo.

**A published document can only be taken down; only a document already down can be deleted.** The
reversible rung needs no confirmation and the irreversible one keeps its checkbox, so the asymmetry is
in the control rather than in prose about it. **The guard is in the action, not only in the markup** —
a hidden control is not a refusal, and this action destroys every stored file, so `?/remove` answers
409 for a published document and `tests/e2e/admin-documents.spec.ts` POSTs past the screen to prove it.

**And the delete's copy gained a sentence §9.4's work is what earned.** `document.deleted` declares no
slug, and the row is gone, so after a delete every audit event about that document renders as *"a
document"* — the trail survives with nothing left to name. That is a real cost of the irreversible
rung, it was invisible until the subject sentence made it legible, and the operator is now told about
it before they tick the box.

### 9.6 Branding (A7)

The live contrast readout is the only new mechanism, and it shares §2.4's function.

Save/Discard with a last-saved line. "What this affects" is static copy, including its load-bearing
line — **not this console** — which is true precisely because the console's accent is a `--ui-` token
and the operator's is `--tc-`, and it stays true only while that boundary does.

**Amended in phase 5.**

**Discard is a link, not a `type="reset"`.** There is no client state to roll back — the fields are
what the load returned — so discarding *is* re-reading the server. A reset after a failed submit would
restore the rejected values, which is the opposite of what the word means. It carries
`data-sveltekit-reload`, because SvelteKit's client router treats a link to the page it is already on
as a no-op and never re-runs the load, leaving every field exactly as the operator left it.

**The readout measures the operator's primary colour against their own surface colour.** That is the
pair §2.4 measures and the pair a portal visitor has to resolve — not a measurement against the
console, which the page's own copy says branding does not affect.

**Amended in phase 6, on two places the figure is smaller than the product.** A7 shows one accent
colour; the console has **three** — primary, surface and ink — which is the three-hex model CLAUDE.md
records as deliberate, and §2.4's contrast readout needs the pair to measure. And A7's fields are
`Portal domain` (with a Visit link) and `Requester contact`, where the console has `Imprint`,
`Privacy` and `Contact email`: those are the fields the portal's footer actually renders and two of
them exist because a public page in this jurisdiction has to carry them. Both stand.

**Amended in phase 6 a second time, on the shape of the screen rather than its readout.** A7 lays it
out in **two columns** with "What this affects" as a right rail — it is what an operator checks
*while* changing a colour, so it belongs beside the fields and not under them — and groups the
fields into two named panels, **Identity** and **Portal appearance**. One unnamed panel made
"organisation name" and "imprint URL" read as the same kind of setting. The logo control becomes a
preview tile beside a dashed replacement target, sharing the document editor's dropzone shape for
the reason that one is written that way: the target wraps the real `<input type="file">` rather than
replacing it, so with no JavaScript the control still works and its test id never moved.

### 9.7 API tokens (A8)

A8 puts the reveal on the **list** page, but the mint action lives on `/admin/tokens/new` and returns
the plaintext as an action result.

Resolution: the new-token form posts to the **list route's** action (`action="/admin/tokens?/mint"`),
so the response renders the list page with the reveal block above the table. The secret then exists
only in that one POST response body — never in a URL, never in a cookie, never stored — and "I have
stored it" is a plain navigation back to the clean list URL, which is what A8 means by dismissing the
block server-side. **No new state anywhere**, which is the property that matters: this is the one
moment the credential exists outside the caller's hands (§3.2).

A8's other note is kept as written: the reveal is a block on the page, not a modal, because a modal
would be the only path to the secret and closing it by accident would lose it.

**Amended in phase 5, by building it.** The resolution above is right and is what shipped, but it
depends on two things it did not say, and one of them would have failed silently.

**The form carries no `use:enhance`, and must not.** Kit's fallback applies an action result only when
`location.pathname === action.pathname` — *"otherwise `form` will be updated erroneously"*,
`@sveltejs/kit/src/runtime/app/forms.js` — so an enhanced cross-route post discards the result
entirely. The one credential this form exists to produce would have been dropped on the floor without
an error. The native POST is also what makes the dismissal work: the browser sits on
`/{locale}/admin/tokens?/mint` afterwards, so "I have stored it" is a *real* navigation to the clean
path. Enhance it and the URL is already clean, and that link does nothing.

**A rejected mint redirects back to the form** rather than returning `fail()`, which — unenhanced —
would render the token table while telling the operator a field is required, with no field on screen.
`redirect(303, '/{locale}/admin/tokens/new?error=<field>')` names the field in the query, which is all
there is to carry: a rejected mint produced no token and no row, so nothing is persisted and nothing
secret travels. `error-token` stays exactly where it is.

**And the claim that `api.spec.ts` could not tell the difference was too strong.** Every frozen id
survives verbatim, which is §10's contract and the thing that mattered; what needed one edit is the
response-URL predicate its `submitAndWait` waits on, because the POST target moving is the whole point
of this resolution. Five cases time out on `waitForResponse` without it — verified by running the spec
untouched first.

**Amended in phase 6: the figure predates two columns and one vocabulary.** A8 draws six columns and
the console has seven, adding `ASSERTABLE LABELS` and `CREATED` — both are real features shipped
after the figure was drawn, and a token's label set is exactly what an operator reviewing a token
needs to see. A8's scopes (`audit:read`, `content:write`, `grants:read`) are illustrative and the
real vocabulary is `activity:read` and `facts:write`; the scope names are §10's frozen contract and
cannot follow a mockup.

### 9.8 Insights (new route)

`/admin/insights` receives the four analytics panels and the window selector verbatim.
`analytics.spec.ts` retargets — the one test file §11's contract-preservation rule does not cover.

**Amended in phase 2: `/admin` becomes a 303 to `/admin/insights`, for one phase.** Not a placeholder
screen — an inert screen is the promise `REDESIGN-DEFERRED-SURFACES` argues a console should not make.
The redirect lives until phase 3 puts §8's Overview at `/admin`, and for that phase the org-block link
and the Insights nav entry lead to the same page. `signInAs` in `tests/helpers/admin.ts` asserted
`toHaveURL(/\/admin$/)` after the OIDC callback, so its regex was relaxed to admit both; that stays
true when phase 3 restores `/admin`. `src/routes/auth/callback/+server.ts` was deliberately not
touched — it should not have to know where the console's front door currently leads.

### 9.9 States sheet (`/admin/_states`)

`error(404)` unless `import.meta.env.DEV`. Not in the nav, unreachable in a production build, no
auth surface added.

**A correction to an earlier draft of this section, established by building the branch and grepping
the output:** the guard does **not** remove the page from the production bundle. `import.meta.env.DEV`
eliminates dead code inside `+page.server.ts` only; it has no reachability relationship to the
separately compiled `+page.svelte` chunk, which SvelteKit emits for every route under `src/routes`
regardless of what the load function does. `build/client/` therefore contains the compiled markup and
the route path in the client manifest. That is accepted rather than engineered around: the page holds
no secrets, the admin layout's `locals.staff` guard still applies above it, and the route 404s. It renders every primitive × variant × state **from the real components**, so a
drifted primitive is visible in one place rather than on whichever screen nobody re-checked.

**Amended in phase 6, on a figure the harness cannot photograph and on the vocabulary it draws.**
A10 is the states sheet, and the sweep had to compare it against `src/app.css` rather than against a
capture: the route 404s outside dev by the design above, and the capture harness runs the production
build. A10's status row includes `Withdrawn`, `Expired` and `On file`, and the console has states for
none of the three — `Withdrawn` is the deferred surface §8.5 settles, and the other two are badges
A10 draws without naming what produces them. They are not implemented for the same reason
`Withdrawn` is not: a badge is the end of a mechanism, never the start of one.

---

## 10. Contracts

**Every existing `data-testid` and accessible name survives verbatim** unless the mockups delete the
element outright. The e2e suite stays green throughout and is the evidence each screen still behaves;
new elements get new ids. The single exception is `analytics.spec.ts`, whose page moves (§9.8).

This is a rule and not an aspiration because the alternative is losing the net exactly while the
largest change lands.

---

## 11. Verification

Beyond the suite staying green:

- **Token contrast**, both ramps (§2.4).
- **One filled button per admin route.** `Button` emits `data-variant`; one e2e test walks every
  admin route asserting at most one `[data-variant="primary"]`. This turns A10's *"only one filled
  button per page; if a page seems to need two, the second is secondary"* from a guideline into
  something the suite refuses to let drift. **Corrected in phase 3: it does not fail on the
  dashboard's window selector**, which marks exactly one of three windows `primary` at a time — so
  that page shows one filled button and passes. The selector was left as §9.8 moved it. The
  assertion still landed in phase 3 as scheduled, and because it never failed on its own, a mutation
  is what proves it works: filling all three windows fails it, naming the route and the count. The
  walk reads its routes from the rendered nav rather than from `ADMIN_SECTIONS`, because importing
  the registry into a Playwright spec drags in `@lucide/svelte`'s raw `.svelte` icons, which Node
  refuses to load.
- **Blocked-grant derivation**, as an integration test, exercising **both** drifts of §4: a retired
  version, and `LOCALES` gaining a locale the effective version has no body for. The second would
  otherwise only be found in production.
- **Filtered-empty keeps the header** — asserting that the "No requests match `acme` — clear search"
  row **arrives**, never that data rows are absent. An absence assertion is satisfied the instant it
  is evaluated and cannot fail.
- **The nav assertion**, replaced per §7.2, with its comment.
- **Segment state survives a reload**, which is the point of putting it in the query string.
- **No-JS rendering** of at least one TanStack list, asserting rows are present in the server HTML.

**Discipline, from the things that already cost a day.** `lsof -ti :4173 | xargs kill` before any
e2e run cited as evidence, because `reuseExistingServer` is true unless `CI` is set and will
otherwise hand back a stale server and a meaningless pass. New integration tests run under
`--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=N`, with cleanup scoped to rows
the file created rather than table-wide sweeps.

And the general one: reading a diff tells you what the code says, not what it does. Run it.

---

## 12. Phases

Each ends green. Nothing half-lands.

1. **Foundation** — token values, the retuned scale, the portal's one-step bump, the `text-xs`
   sweep, `@lucide/svelte`, the TanStack internals swap with the props preserved, every primitive
   change in §6, and `/admin/_states`. The existing e2e suite must stay green **untouched**:
   primitives are drop-in, and a spec breaking here means the primitive is wrong.
2. **Chrome** — §7 entire, plus the `/admin/insights` move, which leaves `/admin` a 303 to it and the
   nav at 20 entries until phase 3 supplies Overview and the screen under it.
3. **Overview** — §8 entire, plus §11's one-primary assertion. `/admin` stops being a redirect and
   becomes the Overview; the nav reaches the 21 entries §7.2 counted, which needed
   `isSectionActive` to match the console's root exactly — every other admin path starts with
   `/admin/`, so a prefix match marked the Overview current on all twenty other screens.
4. **Work screens** — A2, A3, A4, each adopting per-column `ColumnDef`s (§5.2). **Landed with two
   additions.** Per-column **sorting** was brought forward from phase 5 by the repository owner's
   decision, because it is one change to how a column is declared and every screen in this phase
   consumes it (§5.2). And `/admin/grants/[id]`, a route this spec did not schedule, was built to
   close `GRANT-DETAIL-MISSING` — §7.4 sheds two columns *into the detail view*, and until this phase
   there was no detail view to shed them into.
5. **Content and settings screens** — A5, A6, A7, A8. **Landed with three additions and one
   deliberate omission.** Two pieces of shared groundwork this list did not schedule: `DataTable`'s
   **density** prop, because A5's 32px ledger row is a property of the table and not of the page; and
   **`$lib/contrast.ts`**, because A7's readout runs in the browser and the maths it needs lived in a
   server module a component may never import. Plus one refactor §4 had been asking for since phase 4
   wrote its liveness inline: **`grantIsLive`**, named once in SQL before A6's take-down count became
   its second caller. Left out deliberately: **`settings/access` and `settings/integrations`**. This
   list scopes the phase as A5–A8, neither screen has a mockup, and inventing layouts for them would
   make the design mine rather than the A-series'.
6. **Sweep** — a screenshot pass at 1440×900 and 900×900 against the mockups, and the backlog
   entries below. **Landed, with the mockups arriving first.** The A-series was in the conversation
   that produced this spec and nowhere else until 2026-09-11 (`REDESIGN-MOCKUPS-MISSING`, open since
   phase 1); it is now `docs/design/admin-redesign/`, and this phase is the comparison it was
   blocking.

   Two viewports became three, and not the third this list would have guessed. The figures are not
   all one locale: **A1–A8 and A10 are English at 1440×900, A9 is German at 900×900** and says so in
   its own caption. So the passes are English-wide, German-wide (§13's long-string stress case) and
   German-narrow. **Both viewports this list named were right** — an early draft of the phase-6 plan
   argued 900×900 could not see A9 and added a fourth; A9's caption said otherwise.

   Groundwork this list did not schedule: a **capture harness** (`tests/e2e/shots.spec.ts`, skipped
   unless `SHOTS=1`), because nothing in the repository took a screenshot and the comparison needed
   111 of them. It seeds a blocked grant, an expiring one and a revoked one through the real forms,
   after a first pass against an almost-empty console produced two findings that were fixture
   artifacts rather than defects.

   **63 differences, 18 fixed.** Six were the console contradicting a written section — §8.1's "age
   of the oldest" rendering a date, §7.4's columns shedding at `md` where A9 says 1024, A10's
   description weight, §9.6's contrast readout showing a number with no verdict, and A4's segment
   vocabulary. The rest were cheap figure-driven repairs. What was left is filed rather than
   forgotten: `AUDIT-SUBJECT-UNREADABLE` (the largest, and also why A5's rows were not the 32px §9.4
   specifies — **since built**, and §9.4's last amendment is what it decided),
   `REDESIGN-STRUCTURAL-GAPS`, `REDESIGN-ROW-AFFORDANCES`, `DOC-TAKEDOWN-IS-DELETE`,
   `REQUEST-INFO-BRANCH` and `NDA-VERSION-RETIRE-UNREACHABLE` — the last being a hole this spec did
   not know it had, since §4's first drift turns out to have no operator-reachable mechanism.

   Of the five backlog entries this list owed, **four were already filed** in phase 1 as
   `REDESIGN-DEFERRED-SURFACES`; only the portal pass was missing, and it is now
   `PORTAL-DESIGN-PASS`.

Backlog entries to file in phase 6: global search, notification bell, staff last-sign-in, requester
withdrawal (§8.5.3), and the portal design pass the prior spec's §9 already lists as owed.

---

## 13. Risks, stated rather than discovered

- **The mockups' pixel rhythm will not survive 21 nav entries and real German strings.** §7.2 accepts
  a scrolling nav for exactly this reason. Where a mockup measurement and a real string conflict, the
  string wins and the rhythm gives.
- **The `text-xs` remap is not free** (§2.3). Forty-seven call sites currently mean "small".
- **The one-primary assertion will fail before phase 3 lands.** That is expected and scheduled, not a
  regression to chase.
- **TanStack invites client pagination.** §5.1 is the guard; the audit log is where it would hurt.
- **A Svelte-source-shipping dependency breaks `pnpm dev` and nothing in the suite notices.**
  Discovered during phase 1: `@lucide/svelte` ships compiled `.js` entries that re-export raw
  `.svelte` files, and `vite-plugin-svelte` only auto-`noExternal`s `svelte` itself — so dev SSR
  handed Node a `.svelte` file and 500'd every page importing an icon, including the public
  `/request` and `/subscribe` forms. Production was unaffected because `vite build` bundles SSR
  dependencies regardless, which is exactly why the e2e suite stayed green: **it runs the built
  adapter-node server, so it cannot see a dev-only SSR break.** Fixed with `ssr.noExternal` in
  `vite.config.ts`. The general lesson outlives the specific package: a green suite is evidence
  about the production path only, and any future dependency shipping component source needs the
  same entry.

- **`Blocked` is only as honest as its shared predicate** (§4). If a second implementation of
  effectiveness appears anywhere, the badge and the download will eventually disagree.
