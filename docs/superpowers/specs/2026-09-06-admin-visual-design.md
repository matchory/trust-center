# Admin visual design — Design

**Date:** 2026-09-06
**Status:** Implemented 2026-09-07.
**Author:** Moritz Friedrich (CISO, Matchory), with Claude
**Governing design:** `docs/superpowers/specs/2026-08-28-trust-center-design.md`

Section references of the form "§6.5" are to the governing design unless a document is named.

This document covers the **admin area only**. The portal inherits the token layer defined in §2 but
keeps its current layout and markup; §9 states what a portal pass would still owe.

---

## 1. What is wrong today

The admin area has no design layer at all. `src/app.css` is one line — `@import 'tailwindcss'` — and
every visual decision lives inline at a call site. The consequences are visible without measuring:

- **A nineteen-item flat nav** that wraps mid-label ("Access / rules", "API / tokens", "Audit / log"),
  offers no active state, and gives no clue which of five unrelated concerns a page belongs to.
- **A 1024px content column centred in a 2000px viewport**, so a table of six columns sits in a
  narrow strip with two-fifths of the screen blank on either side.
- **`rounded border` on a `<table>`**, which does not clip its children — the corners in every list
  view are square, and the header cell's background overruns the radius.
- **No focus styling anywhere.** Keyboard operation of a staff console that grants document access
  is currently invisible.
- **No dark mode**, and no way to add one, because there is no token indirection to redefine.

What the area does have is a *de facto* design system that was never named. Eight class strings
account for most of the styling in 4,295 lines of admin markup:

| String | Occurrences |
| --- | --- |
| `rounded border px-2 py-1` (every text input) | 110 |
| `text-sm text-red-700` (every error) | 35 |
| `justify-self-start rounded bg-neutral-900 px-3 py-1.5 text-white` (primary button) | 25 |
| `rounded border bg-white p-4` and variants (panel) | 27 |
| `text-2xl font-semibold` / `mb-6 text-2xl font-semibold` (page title) | 35 |
| `mb-6 flex flex-wrap items-center gap-3` (toolbar) | 15 |
| `rounded border border-red-300 px-3 py-1.5 text-sm text-red-700` (danger button) | 10 |

**This is the central fact of the work.** Extracting these into primitives is not a new abstraction
layer laid over the pages; it is naming something that already exists, and the diff at each call site
is a shrink. The risk profile of this change is therefore closer to a rename than to a rewrite.

## 2. Token layer

### 2.1 The mechanism, and the mistake it avoids

Tailwind v4's `@theme` block **inlines** the value of each custom property into the utility classes it
generates. `bg-canvas` compiles to `background-color: #f7f8fa`, not to `background-color:
var(--ui-canvas)`. Redefining `--ui-canvas` under a dark selector then changes nothing, and the
symptom is a dark-mode toggle that flips an attribute and repaints not one pixel.

`@theme inline` is the form that does not inline: it emits utilities that *reference* the variable.
So the theme is two layers — an alias block that Tailwind reads, and plain custom-property blocks
that carry the values:

```css
@import 'tailwindcss';

@custom-variant dark (&:where([data-theme='dark'], [data-theme='dark'] *));

@theme inline {
	--color-canvas: var(--ui-canvas);
	--color-panel: var(--ui-panel);
	--color-panel-muted: var(--ui-panel-muted);
	--color-line: var(--ui-line);
	--color-line-strong: var(--ui-line-strong);
	--color-ink: var(--ui-ink);
	--color-ink-muted: var(--ui-ink-muted);
	--color-ink-faint: var(--ui-ink-faint);
	--color-accent: var(--ui-accent);
	--color-accent-hover: var(--ui-accent-hover);
	--color-accent-ink: var(--ui-accent-ink);
	--color-accent-surface: var(--ui-accent-surface);
	--color-ok: var(--ui-ok);
	--color-ok-surface: var(--ui-ok-surface);
	--color-warn: var(--ui-warn);
	--color-warn-surface: var(--ui-warn-surface);
	--color-danger: var(--ui-danger);
	--color-danger-surface: var(--ui-danger-surface);
}

:root {
	/* Both ramps are declared here, unconditionally, and named by mode. */
	--ui-light-canvas: #f7f8fa;
	--ui-dark-canvas: #0e1116;
	/* …and so on for every token in the §2.2 table. */

	/* The active ramp is chosen by aliasing, never by restating a hex. */
	--ui-canvas: var(--ui-light-canvas);
}

[data-theme='dark'] { --ui-canvas: var(--ui-dark-canvas); }

@media (prefers-color-scheme: dark) {
	:root:not([data-theme='light']) { --ui-canvas: var(--ui-dark-canvas); }
}
```

The dark selector appears twice because `system` must follow the OS while an explicit `light` must
override it, and CSS cannot share one declaration block across a bare selector and one inside a media
query. The aliasing above is what keeps that from meaning duplicated hexes: **the two dark selectors
contain `var()` references only, and every literal colour appears exactly once, in `:root`.** A
palette edit is therefore a one-line edit, and the two dark selectors can never drift apart.

`@custom-variant dark` is declared for the residual cases where a `dark:` utility is genuinely needed
— an image's opacity, a border that must disappear rather than change hue. Colour does not need it;
the tokens already swapped.

**The prefix is `--ui-`, not `--tc-`, and that is not cosmetic.** `brandingCss()` emits
`:root { --tc-primary; --tc-surface; --tc-ink }`, and `app.css` is imported by the *root* layout, so
it loads on portal pages alongside `/branding.css`. A design-system token named `--tc-ink` would be a
second `:root` declaration of a property an operator already controls, resolved by stylesheet order.
The two namespaces stay disjoint: `--tc-*` is the operator's, `--ui-*` is the product's.

### 2.2 Values

Cool-grey neutrals, one deep slate-blue accent. Status hues carry meaning in this product — a denied
request, an expiring grant, a stalled audit sink — so the accent stays out of their range.

| Token | Light | Dark |
| --- | --- | --- |
| `canvas` | `#F7F8FA` | `#0E1116` |
| `panel` | `#FFFFFF` | `#161A21` |
| `panel-muted` | `#F1F3F6` | `#1D222B` |
| `line` | `#E2E5EA` | `#262C36` |
| `line-strong` | `#CBD1DA` | `#38404D` |
| `ink` | `#14181F` | `#E6EAF0` |
| `ink-muted` | `#55606E` | `#9AA5B4` |
| `ink-faint` | `#8A94A3` | `#6B7684` |
| `accent` | `#2E5AAC` | `#7CA2E8` |
| `accent-hover` | `#274C91` | `#9BB8EF` |
| `accent-ink` | `#FFFFFF` | `#0E1116` |
| `accent-surface` | `#E8EEF9` | `#1B2740` |
| `ok` | `#067647` | `#4ED08C` |
| `ok-surface` | `#E6F4EC` | `#12291F` |
| `warn` | `#B54708` | `#E5A254` |
| `warn-surface` | `#FDF0E3` | `#2B2013` |
| `danger` | `#B42318` | `#F27A72` |
| `danger-surface` | `#FDECEA` | `#2E1817` |

`ink-faint` clears 3:1 but not 4.5:1 against `panel`. **It is for placeholder text and disabled
controls only** and must never carry information a user needs — a muted timestamp is the easy way to
violate it, and "use your judgement" is how that rule dies.

So the rule is made structural rather than reviewed: `text-ink-faint` is set **inside the primitives**
— on `::placeholder` and on `:disabled` — and the guard test in §8 fails if the class appears anywhere
under `src/routes/(admin)`. Migration therefore maps *both* `text-neutral-500` and `text-neutral-600`
to `text-ink-muted`; there is no page-level decision to get wrong.

### 2.3 Type and density

Tailwind v4 already ships `--font-sans` and `--font-mono` as system stacks, and `--radius-sm` /
`--radius-md` at exactly the 4px and 6px this design wants. **None of them is redeclared** — a token
whose value equals the default is a line that can only drift. The `@theme inline` block carries the
eighteen colours and nothing else.

| Role | Size / weight | Where |
| --- | --- | --- |
| Page title | 20px / 600 | `PageHeader` |
| Section title | 15px / 600 | `Panel` headings |
| Body | 14px / 400 | default |
| Small | 13px / 400 | table cells, help text |
| Micro label | 11px / 500, `0.06em` tracking, uppercase | table headers, `dl` terms, sidebar group headings |

`@layer base` adds two rules that no call site should have to remember:

- `font-variant-numeric: tabular-nums` on `table`, `time`, and `.tabular`, so columns of dates,
  counts and expiry timestamps stop shifting as they change.
- A single `:focus-visible` ring — `outline: 2px solid var(--ui-accent); outline-offset: 2px` — on
  every focusable element. This is a genuine accessibility fix, not a cosmetic one; there is no
  focus indicator in the admin area today.

Radii: `sm` 4px (inputs, badges' square variant), `md` 6px (buttons, panels), `full` (status pills).
Table row height settles at 40px from `padding: 10px 12px` on 13px text.

### 2.4 Branding and the admin area

The admin shell shows the operator's logo and organisation name and **nothing else from branding**.
It does not load `/branding.css`. `--tc-primary` is a six-digit hex an operator can set to anything
that passes the regex in `src/lib/server/content/branding.ts`, including values that fail contrast as
a 2px focus ring or as button text. The portal is where an operator's brand belongs; the console
that grants access to their documents stays legible by construction.

## 3. The shell

### 3.1 Layout

A two-column grid: a 240px sidebar, sticky and full-height, and a content column at
`mx-auto max-w-[1200px] px-8 py-8`. The current `max-w-5xl` centred inside a full-width page is what
strands a table in the middle of a wide screen.

Below the `lg` breakpoint the same `<nav>` reflows — by CSS alone, with no second copy of the markup
— into a horizontally scrollable strip above the content, groups separated by their labels inline.

A disclosure widget was the first instinct and is the wrong answer twice over. A `<details>` cannot
be reliably forced open by CSS at wide viewports, so honouring it would mean rendering the nav twice;
and a JavaScript drawer would either render collapsed on the server, leaving a no-JS operator with no
navigation at all, or render open and visibly collapse on hydration. A strip needs neither, which
also keeps every link in the DOM and visible at every viewport — so the assertions in
`tests/e2e/admin-audit.spec.ts:37` and `tests/e2e/admin-integrations.spec.ts:61` hold at any window
size, not merely at Playwright's 1280px default.

### 3.2 Grouping

`AdminSection` gains one field:

```ts
group: 'access' | 'content' | 'integrations' | 'settings' | 'audit';
```

One word per entry preserves the property the file's own comment claims — that adding a section is a
one-line change.

| Group | Sections |
| --- | --- |
| Access | Requests, Grants, Access rules, Groups, Agreements, Requesters |
| Content | Documents, Controls, Certifications, Subprocessors, FAQ, Updates |
| Integrations | Integrations, API tokens, Labels, Facts |
| Settings | Branding, Access settings |
| Audit | Audit log |

Group headings render as micro labels. A group whose every entry is filtered out by the caller's role
renders nothing at all — an approver must not see an empty "Integrations" heading, which would
disclose the shape of what they are refused.

The sidebar header carries the logo and organisation name; the footer carries staff email, the role
badge, the theme control and sign out. Every `data-testid="admin-nav-{last path segment}"` keeps its
current derivation exactly, and role filtering keeps its current semantics: the nav shows only what
the route would allow, so no link ever 403s.

### 3.3 Active state

The one piece of genuine logic in the shell. The rule: a section is active when the locale-stripped
pathname equals its path, or begins with its path followed by `/`. It lives in
`src/lib/admin/sections.ts` as an exported function so it can be unit-tested without rendering.

**A first draft of this document justified the rule by claiming a plain `startsWith` would light up
Requests while the operator is on Requesters. That is false**, and the test written to pin it was
therefore decoration: `/admin/requests` is not a string prefix of `/admin/requesters` — they diverge
at `s` against `e`. Checked exhaustively, no two of the nineteen section paths form a prefix pair
(0 of 361 ordered pairs), and naive and correct agree on all 760 real-path probes. Today the two
implementations are behaviourally identical.

The rule is still the right one, for reasons that are actually true:

- It is correct by construction rather than by accident of the current path set. Adding a section at
  `/admin/settings` beside `/admin/settings/access` would silently double-activate under `startsWith`.
- A sibling URL that is not a section — `/admin/requests-archive`, say — wrongly activates Requests
  under `startsWith`.

Both are futures, not present bugs, and that has a consequence for the test: **a case built from the
real section list cannot fail**, whichever implementation is in place. The guard only has teeth if
the test uses synthetic paths that genuinely collide. §8 pins those.

## 4. Primitives

New directory `src/lib/components/ui/`, distinct from `admin/` (page-specific composites) and
`portal/`. Each component replaces a string counted in §1; none is speculative.

| Component | Replaces | API |
| --- | --- | --- |
| `Button` | primary and danger button strings | `variant: primary \| secondary \| danger \| ghost`, `size: sm \| md`, renders `<button>` or `<a>` on `href` |
| `Input` / `Select` / `Textarea` | `rounded border px-2 py-1` × 110 | native attributes passed through |
| `Field` | evolves `admin/FormField.svelte` | `label`, `hint`, `error`, wraps the above |
| `Panel` | `rounded border bg-white p-4` × 27 | optional `title`, `description`, `actions` |
| `PageHeader` | 35 page titles and the 15 toolbars paired with them | `title`, `description`, `back`, `actions` |
| `Badge` | status, role and tier spans | `tone: neutral \| ok \| warn \| danger \| info` |
| `DescriptionList` | the `dl grid-cols-[auto_1fr]` detail pattern | term/detail snippet pairs |
| `EmptyState` | `"No entries yet."` in a bare `<td>` × 15 | `message`, optional `action` |

`admin/DataTable.svelte` is rebuilt on these rather than replaced: same props, same
`{testIdPrefix}-{row.id}` composition — which, per `CLAUDE.md`, has no `-row-` segment and must keep
not having one. What changes is inside: a toolbar pairing the search box with a result count, a
sticky header, hairline row separators with a hover tint, a right-aligned trailing actions column,
and `overflow-hidden` on a wrapper element so the radius actually clips.

`portal/Badge.svelte` and the new `ui/Badge.svelte` overlap. The portal's is left alone in this pass;
§9 records the merge.

## 5. Dark mode

### 5.1 Transport

`app.html` gains a `%theme%` placeholder on `<html>`, filled by the existing `transformPageChunk` in
`src/hooks.server.ts:194` — the same mechanism already used for `%lang%`.

**The attribute is written only for admin routes**, detected on `event.route.id` (which is set before
`handle` resolves, and is locale-prefix-independent). This is not tidiness. Portal responses are
cacheable and cookie-free by design; a response whose HTML varied by a cookie would let a shared
cache serve one visitor's theme to another, and would need a `Vary: Cookie` that defeats the caching
the portal exists to allow. The portal therefore follows `prefers-color-scheme` and nothing else.

### 5.2 The control

A plain form `POST` to `/admin/theme`, unprefixed by locale — mirroring the `action="/auth/logout"`
the current header already posts to. The endpoint sets a cookie and returns `303`.

- Cookie `__Host-tc_theme`, options identical to `STAFF_COOKIE_OPTIONS`
  (`path: '/'`, `httpOnly: true`, `sameSite: 'lax'`, `secure: true`), per the standing rule that set
  and delete options come from one source and are never inlined.
- Values `light | dark | system`; anything else is rejected with `400`. `system` **deletes** the
  cookie rather than storing the word, so the absence of an attribute and the absence of a cookie
  mean the same thing.
- `+server.ts` endpoints do not run the `(admin)` layout's server load, so the handler checks
  `locals.staff` itself and `403`s without it.
- The form carries the current pathname in a hidden field. It is accepted only if it begins with a
  single `/` — a value beginning `//` or `/\` is an open redirect and is replaced with `/admin`.
  There is no `redirectTo` precedent in this codebase to copy, so this validation is written once in
  the handler and unit-tested.

  **Checking only the character after the first slash is not enough**, and the first implementation
  of this got it wrong. The WHATWG URL parser strips ASCII tab, CR and LF from a URL *before*
  parsing it, so `/⇥/evil.example` reaches the browser as `//evil.example` — protocol-relative, and
  off-origin. A tab is a legal HTTP header character, so the value survives all the way to
  `Location`. The guard therefore strips those three characters first and validates what the parser
  will actually see.

No client JavaScript, no `localStorage`, no flash of the wrong theme, and nothing that
`style-src 'self'` or the absence of `script-src 'unsafe-inline'` objects to. The cost is a page
navigation per toggle, which is acceptable for a preference changed about twice a year.

### 5.3 Dark mode as the completeness test

Every hardcoded colour in the 45 admin pages — `bg-white`, `text-neutral-600`, `border`,
`text-red-700` — must become a token utility (`bg-panel`, `text-ink-muted`, `border-line`,
`text-danger`) for dark mode to work. That makes dark mode the acceptance test for the migration
rather than a feature bolted beside it: **switch the theme and anything still glaring white is a page
that was not migrated.** A missed page announces itself instead of hiding.

§8 adds a unit test that greps admin `.svelte` sources for raw palette classes, so the property
survives the next page somebody adds.

## 6. Files

**New**

- `src/lib/theme.ts` — cookie name, options, the `light | dark | system` parser
- `src/routes/(admin)/admin/theme/+server.ts` — the `POST` handler
- `src/lib/components/ui/*` — the nine primitives of §4

**Edited**

- `src/app.css` — the whole of §2
- `src/app.html` — `%theme%` placeholder
- `src/hooks.server.ts` — extend the existing `transformPageChunk`
- `src/lib/admin/sections.ts` — `group` field, active-path matcher
- `src/routes/(admin)/admin/+layout.svelte` — the shell of §3
- `src/lib/components/admin/DataTable.svelte`, `FormField.svelte`
- the 45 pages under `src/routes/(admin)/admin/` — mechanical

**Deliberately untouched**

- everything under `src/routes/(portal)/`, `src/lib/components/portal/`
- `src/lib/server/content/branding.ts` and `/branding.css` — the portal's contract with operators is
  unchanged by this work

## 7. Sequence

Each step is provable before the next begins.

1. **Tokens and dark plumbing.** §2, §5.1, §5.2. Verify: the toggle flips a real repaint on the
   dashboard, `system` follows the OS, no flash on reload, `pnpm check` clean.
2. **Shell.** §3. Verify: the active-path unit test, then `admin-audit.spec.ts` and
   `admin-integrations.spec.ts` green — those two are the nav's contract.
3. **Primitives.** §4, built against the dashboard and one list page. Verify: `pnpm check` clean.
4. **Page migration**, in four batches by nav group. Verify: the e2e specs covering that group green
   after each batch, and a dark-mode look at each batch's pages per §5.3.
5. **Whole suite and review.** §8.

## 8. Verification

| Claim | Evidence |
| --- | --- |
| Active state is correct | Unit test on the matcher, using **synthetic** paths that genuinely collide — `isSectionActive('/admin/settings', '/admin/settingsx')` is false while `('/admin/settings', '/admin/settings/x')` is true. Cases drawn from the real section list cannot distinguish the two implementations and are documentation, not coverage. Real-path cases still assert `/admin/requests/{id}` activates Requests and that the two `/admin/settings/*` pages activate one entry each |
| Theme values are validated | Unit test on the parser: unknown value rejected, `system` deletes |
| The redirect cannot be hijacked | Unit test: `//evil.example` and `/\evil.example` fall back to `/admin` |
| No page kept a raw palette class | Unit test greps `src/routes/(admin)/**/*.svelte`, `src/lib/components/ui/**` and `src/lib/components/admin/**` for `bg-white`, `bg-neutral-`, `text-neutral-`, `border-neutral-`, `text-red-`, `text-amber-`, `bg-amber-` |
| `ink-faint` carries no information | The same guard test fails on `text-ink-faint` under `src/routes/(admin)` — the tone exists only inside the primitives, on `::placeholder` and `:disabled` |
| The nav contract holds | `pnpm test:e2e` — `admin-audit`, `admin-integrations` assert testid presence and absence by role |
| Nothing else regressed | Full `pnpm test:e2e`, including `security.spec.ts` (CSP, and no public route setting a cookie — the theme cookie is set only by an admin-authenticated POST) |
| It actually looks better | Screenshots of six pages — dashboard, grants list, request detail, branding settings, audit log, API tokens — in light and dark, looked at rather than inferred from the diff |

The last two are stated as work, not as a formality. `CLAUDE.md` records two occasions in D2 where a
conclusion was offered from reading a diff and was wrong; a visual change is the worst possible
candidate for that.

## 9. Not in this pass

- **The portal.** It inherits the tokens and keeps its markup. A portal pass owes: adopting the
  primitives, merging `portal/Badge.svelte` into `ui/Badge.svelte`, deciding how `--tc-primary`
  composes with `--ui-accent` when an operator has set both, and a `prefers-color-scheme` dark
  palette that an operator's three branding colours do not break.
- **Icons.** No icon set is introduced. The sidebar is text, which reads fine at nineteen entries in
  five groups and adds no dependency, no licence question and no CSP surface.
- **A component gallery route.** Tempting and unearned; the pages are the gallery.
- **Reduced motion.** Nothing in this design animates, so there is nothing to reduce.
