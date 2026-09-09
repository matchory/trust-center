# Admin redesign — Phase 1, Foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Land the token values, the retuned type scale, the icon dependency, every primitive A10 specifies, and TanStack Table underneath `DataTable` — without changing a single screen's behaviour, so the existing e2e suite stays green as the net for all of it.

**Architecture:** Bottom-up. The mockups' primitives are a complete inventory (A10), so nothing is guessed: the token layer changes values only, `DataTable` swaps internals while keeping its props, and every primitive's diff is additive. No route gains or loses a feature in this phase except the dev-only states sheet. A screen that breaks here means a primitive is wrong.

**Tech Stack:** SvelteKit (Svelte 5 runes), Tailwind v4 (`@theme inline`), `@lucide/svelte`, `@tanstack/svelte-table` 9.2.4, Vitest (node unit), Playwright.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`

## Global Constraints

- **Existing `data-testid`s and accessible names are frozen.** Every one survives verbatim unless the mockups delete the element. New elements get new ids (spec §10). No spec file is edited in this phase.
- **Every literal colour appears exactly once, in `:root`, inside a `--ui-light-*` or `--ui-dark-*` ramp.** The two dark selectors contain `var()` references only. `tests/unit/theme-tokens.test.ts` enforces this and must keep passing (spec §2.1).
- **`@theme inline`, never a bare `@theme`.** The existing test forbids `/@theme\s+\{/`; the type scale therefore goes **inside the existing `@theme inline` block**, not a second block (Task 2).
- **`--ui-` and `--tc-` stay disjoint.** `--tc-*` is the operator's namespace via `brandingCss()`; a `--tc-` name in `app.css` is a test failure (spec §2.1).
- **The accent hex is pinned by the mockups (`#1f7a5a`).** If a contrast assertion fails, the *surface* or *hover* moves — never the accent.
- **No new `GrantState`.** `blocked` is a display-only widening (spec §4). `GRANT_STATES` in `src/lib/nda-types.ts` is not touched.
- **Nothing renders "Withdrawn".** No such status exists (spec §8.5.3).
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- `noUncheckedIndexedAccess` is on: `rows[0]` is `T | undefined`; the repo asserts with `!` where a regex guarantees the group.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- Before trusting an e2e result as evidence: `lsof -ti :4173 | xargs kill`, because `reuseExistingServer` is true locally and will otherwise serve a stale build and hand you a meaningless pass.
- There is **no component test harness** — `vitest` runs in a node environment with no DOM. Primitive behaviour is proven by Playwright, and "write the failing test" means writing the failing e2e test.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `docs/design/admin-redesign/A1..A10.png` | Create. The mockups the spec references. |
| `src/app.css` | Modify. Teal ramps, the retuned type steps inside `@theme inline`. |
| `tests/unit/theme-tokens.test.ts` | Modify. Partition the alias block; add the contrast assertions. |
| `tests/unit/type-scale.test.ts` | Create. The five steps' values, and no arbitrary font sizes left in `src/lib/components`. |
| `src/lib/components/ui/Button.svelte` | Modify. Pressed states, danger-fills-on-press, disabled fill, `data-variant`. |
| `src/lib/components/ui/Badge.svelte` | Modify. Optional glyph. |
| `src/lib/components/ui/Input.svelte` | Modify. `mono`. |
| `src/lib/components/ui/Field.svelte` | Modify. Error glyph. |
| `src/lib/components/ui/EmptyState.svelte` | Modify. Optional icon and title. |
| `src/lib/components/ui/Notice.svelte` | Create. Tinted block, three tones, optional action. |
| `src/lib/components/ui/SegmentedFilter.svelte` | Create. Pill group of links with counts. |
| `src/lib/components/ui/StatCard.svelte` | Create. A1's KPI tile. |
| `src/lib/components/admin/GrantStateBadge.svelte` | Modify. `blocked`, and glyphs. |
| `src/lib/components/admin/RequestStateBadge.svelte` | Create. Five statuses plus derived `auto_approved`. |
| `src/lib/components/admin/ContentStateBadge.svelte` | Create. `draft`/`published`/`untranslated`. |
| `src/lib/components/admin/ScopeSummary.svelte` | Modify. Leading icon, optional `Change` action. |
| `src/lib/components/admin/LocaleTabs.svelte` | Modify. Per-locale completeness annotation. |
| `src/lib/components/admin/DataTable.svelte` | Modify. TanStack internals; segments, filtered-empty, problem sub-rows, optional search, column breakpoints. |
| `src/lib/admin/table.ts` | Create. The shared `features` object and column types, so 16 call sites do not each build one. |
| `src/routes/(admin)/admin/_states/+page.svelte` | Create. Dev-only states sheet. |
| `src/routes/(admin)/admin/_states/+page.server.ts` | Create. `error(404)` unless `import.meta.env.DEV`. |
| `tests/e2e/admin-primitives.spec.ts` | Create. States sheet in dev, 404 in the built server, no-JS table rendering, filtered-empty. |
| `messages/{de,en}.json` | Modify. `admin_no_matches`, `admin_clear_search`, `admin_locale_fields_missing`, `admin_locale_empty`, `admin_locale_complete`. |
| `package.json` | Modify. `@lucide/svelte`, `@tanstack/svelte-table`. |

---

## Task 1: Commit the mockups, and the teal ramp with contrast as a test

The spec's every "A4" is a dangling reference until the images are in the repo. And the accent is the change most likely to be made naively: the mockups show one teal, and using it in both ramps is a 2.6:1 failure in dark mode that looks fine in a screenshot taken in light mode.

**Files:**

- Create: `docs/design/admin-redesign/A1.png` … `A10.png`
- Modify: `src/app.css`
- Modify: `tests/unit/theme-tokens.test.ts`

**Interfaces:**

- Consumes: `block()` and `declarations()`, already in `theme-tokens.test.ts`.
- Produces: `--ui-light-accent: #1f7a5a`, `--ui-light-accent-hover: #18624a`, `--ui-light-accent-ink: #ffffff`, `--ui-light-accent-surface: #edf6f2`; `--ui-dark-accent: #4fbf94`, `--ui-dark-accent-hover: #6fd0aa`, `--ui-dark-accent-ink: #08120e`, `--ui-dark-accent-surface: #102a21`. A `contrast(a, b)` helper exported from the test file for Task 2's reuse is **not** wanted — keep it local; Task 2 does not need it.

- [ ] **Step 1: Put the mockups in the repo**

Ask Moritz for the ten PNGs (they were attached to the design conversation, not committed) and save them as `docs/design/admin-redesign/A1.png` through `A10.png`, matching the spec's A-numbers. If he would rather they lived elsewhere, put them there and correct the spec's Reference line in the same commit — what must not survive is a spec whose every figure reference points at nothing.

- [ ] **Step 2: Make the naive palette edit, deliberately**

In `src/app.css`, replace the four light accent values and set the dark ones to the *same* teal. This is the edit to be caught, not kept:

```css
	--ui-light-accent: #1f7a5a;
	--ui-light-accent-hover: #18624a;
	--ui-light-accent-ink: #ffffff;
	--ui-light-accent-surface: #edf6f2;

	--ui-dark-accent: #1f7a5a;
	--ui-dark-accent-hover: #18624a;
	--ui-dark-accent-ink: #ffffff;
	--ui-dark-accent-surface: #102a21;
```

- [ ] **Step 3: Write the failing contrast assertions**

Append to `tests/unit/theme-tokens.test.ts`:

```ts
/**
 * WCAG 2.1 relative luminance. Written out rather than taken from a package
 * because it is nine lines and because a colour-contrast dependency in a
 * security product's tree is a poor trade for nine lines.
 */
function luminance(hex: string): number {
	const int = Number.parseInt(hex.replace('#', ''), 16);
	const channels = [(int >> 16) & 255, (int >> 8) & 255, int & 255];

	const linear = channels.map((value) => {
		const srgb = value / 255;
		return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});

	return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrast(a: string, b: string): number {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light! + 0.05) / (dark! + 0.05);
}

/**
 * The mockups are all light (spec §2.2), so the dark ramp has no drawn
 * reference and these assertions are the only thing between it and a
 * plausible-looking failure. The accent hex is pinned by the mockups: when one
 * of these fails, the surface or the hover moves, never the accent.
 */
describe.each([
	{ mode: 'light', ramp: 'light' },
	{ mode: 'dark', ramp: 'dark' }
])('the $mode accent ramp', ({ ramp }) => {
	const value = (name: string) => {
		const hex = root.get(`--ui-${ramp}-${name}`);
		if (!hex) throw new Error(`--ui-${ramp}-${name} is not declared in :root`);
		return hex;
	};

	// 1.4.3: body text and the underlined links the console draws in accent.
	it('reaches 4.5:1 against the panel and the canvas', () => {
		expect(contrast(value('accent'), value('panel'))).toBeGreaterThanOrEqual(4.5);
		expect(contrast(value('accent'), value('canvas'))).toBeGreaterThanOrEqual(4.5);
	});

	// The active nav item and every `info` badge are accent-on-accent-surface.
	// This is the tightest pair in the palette, which is why it is asserted
	// rather than eyeballed.
	it('reaches 4.5:1 against its own surface', () => {
		expect(contrast(value('accent'), value('accent-surface'))).toBeGreaterThanOrEqual(4.5);
	});

	// 1.4.11: the focus ring is `outline: 2px solid var(--ui-accent)` on a
	// panel. A console that grants document access must be keyboard-operable
	// visibly.
	it('reaches 3:1 for the focus ring', () => {
		expect(contrast(value('accent'), value('panel'))).toBeGreaterThanOrEqual(3);
	});

	// A filled primary button is accent-ink on accent.
	it('reaches 4.5:1 for text on a filled accent', () => {
		expect(contrast(value('accent-ink'), value('accent'))).toBeGreaterThanOrEqual(4.5);
	});
});
```

- [ ] **Step 4: Run it and watch the dark ramp fail**

Run: `pnpm test:unit tests/unit/theme-tokens.test.ts`
Expected: the `light` cases pass; **the `dark` cases fail** — `contrast('#1f7a5a', '#161a21')` is about 2.6, well under 4.5. That failure is the reason this task exists.

- [ ] **Step 5: Derive the dark ramp**

Replace the dark accent block from Step 2 with values chosen for the dark panel rather than copied from the light ramp:

```css
	--ui-dark-accent: #4fbf94;
	--ui-dark-accent-hover: #6fd0aa;
	--ui-dark-accent-ink: #08120e;
	--ui-dark-accent-surface: #102a21;
```

- [ ] **Step 6: Run the unit suite**

Run: `pnpm test:unit`
Expected: PASS, including the pre-existing structural assertions — every literal still appears exactly once in a ramp, and both dark selectors still contain only `var()` references.

If the light `accent on its own surface` case fails, lighten `--ui-light-accent-surface` (`#f0f8f4`) and re-run. Do not darken the accent.

- [ ] **Step 7: Commit**

```bash
npx prettier --write src/app.css tests/unit/theme-tokens.test.ts
git add docs/design/admin-redesign src/app.css tests/unit/theme-tokens.test.ts
git commit -m "feat(admin): the console accent becomes teal, with contrast as an assertion"
```

---

## Task 2: The type scale, retuned on Tailwind's own steps

A10 specifies five sizes with weights. They replace the `text-[13px]`, `text-[15px]` and `text-[11px]` literals currently scattered across four components (spec §2.3).

The mechanism has a trap: the existing test forbids a bare `@theme { … }`, so the steps go **inside the existing `@theme inline` block** — which then breaks two assertions written when that block held nothing but colours. Both are updated here deliberately.

**Files:**

- Modify: `src/app.css`
- Modify: `tests/unit/theme-tokens.test.ts`
- Create: `tests/unit/type-scale.test.ts`

**Interfaces:**

- Consumes: `block()`, `declarations()`, `aliases` from `theme-tokens.test.ts`.
- Produces: `--text-xs` `0.625rem`, `--text-sm` `0.78125rem`, `--text-base` `0.84375rem`, `--text-lg` `0.90625rem`, `--text-2xl` `1.75rem`, each with a `--line-height` and `--font-weight` companion. `xl` and `3xl` are **not** declared and keep Tailwind's defaults.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/type-scale.test.ts`:

```ts
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

/** A10's scale, as the spec's §2.3 table states it. */
const SCALE = {
	'--text-xs': { size: '0.625rem', weight: '500' },
	'--text-sm': { size: '0.78125rem', weight: '500' },
	'--text-base': { size: '0.84375rem', weight: '300' },
	'--text-lg': { size: '0.90625rem', weight: '600' },
	'--text-2xl': { size: '1.75rem', weight: '600' }
};

describe('the type scale', () => {
	// Tailwind's own steps, retuned — not a parallel set of names. A call site
	// reads `text-sm`, and A10's "12.5/500" is stated once (spec §2.3).
	it.each(Object.entries(SCALE))('declares %s at its A10 value', (name, expected) => {
		expect(css).toMatch(new RegExp(`${name}:\\s*${expected.size};`));
		expect(css).toMatch(new RegExp(`${name}--font-weight:\\s*${expected.weight};`));
	});

	// `xl` and `3xl` keep Tailwind's defaults: the portal's page title is `3xl`
	// and must stay 30px, which is why the console's 28px title takes `2xl`
	// rather than growing `xl` (spec §2.3).
	it('leaves xl and 3xl alone', () => {
		expect(css).not.toMatch(/--text-xl:/);
		expect(css).not.toMatch(/--text-3xl:/);
	});
});

describe('the primitives', () => {
	// Six arbitrary font sizes were the reason this scale exists. A seventh
	// would mean the scale is stated in two places again.
	it('use no arbitrary font size', () => {
		// `readdirSync(..., { recursive: true })` rather than a glob: `fs.globSync`
		// is too recent to rely on across the Node versions this repo builds under.
		const root = fileURLToPath(new URL('../../src/lib/components', import.meta.url));
		const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
			.filter((entry) => entry.endsWith('.svelte'))
			.filter((entry) => /text-\[\d+(\.\d+)?px\]/.test(readFileSync(`${root}/${entry}`, 'utf8')));

		expect(offenders).toEqual([]);
	});
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm test:unit tests/unit/type-scale.test.ts`
Expected: FAIL — every `declares --text-*` case fails (nothing is declared yet) and `use no arbitrary font size` fails listing `Panel.svelte`, `DescriptionList.svelte` and `DataTable.svelte`.

- [ ] **Step 3: Declare the steps inside `@theme inline`**

Append to the existing `@theme inline` block in `src/app.css`, after the colour aliases:

```css
	/* A10's scale, on Tailwind's own steps rather than a parallel set of names
	   — so a call site reads `text-sm` and the size is stated once. `xl` and
	   `3xl` are deliberately absent: the portal's page title is `3xl` and must
	   stay 30px, which is why the console's 28px title takes `2xl` rather than
	   growing `xl` (spec §2.3).

	   These sit in the `inline` block because the test above forbids a bare
	   `@theme`, and that guard protects the colour mechanism. Type needs no
	   indirection — nothing redefines a font size per theme — so `inline` costs
	   nothing here. */
	--text-xs: 0.625rem;
	--text-xs--line-height: 1.4;
	--text-xs--font-weight: 500;
	--text-sm: 0.78125rem;
	--text-sm--line-height: 1.45;
	--text-sm--font-weight: 500;
	--text-base: 0.84375rem;
	--text-base--line-height: 1.6;
	--text-base--font-weight: 300;
	--text-lg: 0.90625rem;
	--text-lg--line-height: 1.35;
	--text-lg--font-weight: 600;
	--text-2xl: 1.75rem;
	--text-2xl--line-height: 1.15;
	--text-2xl--font-weight: 600;
```

- [ ] **Step 4: Repair the two colour assertions the new tokens break**

In `tests/unit/theme-tokens.test.ts`, the alias block no longer holds colours alone. Partition it:

```ts
const aliases = declarations(block('@theme inline'));
// The block gained the type scale in phase 1 (spec §2.3). The colour
// assertions below are about the colour mechanism, so they read the colour
// half; `type-scale.test.ts` owns the rest. Partitioning here rather than
// loosening the count keeps "eighteen, and every one an indirection" exact.
const colourAliases = new Map([...aliases].filter(([name]) => name.startsWith('--color-')));
```

Then change the two assertions that used `aliases` to use `colourAliases`:

```ts
	it('declares eighteen colour aliases, each pointing at a --ui- property', () => {
		expect(colourAliases.size).toBe(18);

		for (const [name, value] of colourAliases) {
			expect(name).toMatch(/^--color-/);
			expect(value).toMatch(/^var\(--ui-[a-z-]+\)$/);
		}
	});
```

Apply the same substitution to the "gives every alias target a light ramp…" case, which iterates the alias values to derive its target list.

- [ ] **Step 5: Replace the arbitrary sizes in the primitives**

Four edits, each a literal → step:

- `src/lib/components/ui/Panel.svelte`: the `<h2>`'s `text-[15px] font-semibold` → `text-lg` (the weight now rides on the step).
- `src/lib/components/ui/DescriptionList.svelte`: `[&>dt]:text-[11px]` → `[&>dt]:text-xs`.
- `src/lib/components/admin/DataTable.svelte`: the `<table>`'s `text-[13px]` → `text-sm`, and the `<th>`'s `text-[11px] font-medium` → `text-xs`.
- `src/routes/(admin)/admin/+layout.svelte`: the nav group label's `text-[11px] font-medium` → `text-xs`. (Outside `src/lib/components`, so the test does not catch it; it is the same literal and belongs in the same commit.)

- [ ] **Step 6: Run the unit suite**

Run: `pnpm test:unit`
Expected: PASS — the new scale cases, the repaired colour cases, and the arbitrary-size sweep.

- [ ] **Step 7: Verify the companion weights actually emit**

The `--text-*--font-weight` companion is read at build time, and this is the one mechanism in the task taken on documentation rather than demonstrated. Prove it:

```bash
pnpm build
grep -ro --include='*.css' -m1 '\.text-lg{[^}]*}' .svelte-kit/output/client/_app/immutable/assets | head -3
```

Expected: the rule contains **both** `font-size` and `font-weight`.

If it contains only `font-size`, the companion is not supported in an `inline` block. Fall back: drop the five `--font-weight` companions, keep `font-semibold` / `font-light` utilities at the call sites, delete the weight half of the `type-scale.test.ts` assertion, and note the amendment in the spec's §2.3. Do not leave a declared-but-ignored token behind.

- [ ] **Step 8: Commit**

```bash
npx prettier --write src/app.css tests/unit/*.test.ts src/lib/components/ui/Panel.svelte \
	src/lib/components/ui/DescriptionList.svelte src/lib/components/admin/DataTable.svelte \
	'src/routes/(admin)/admin/+layout.svelte'
git add src/app.css tests/unit src/lib/components 'src/routes/(admin)/admin/+layout.svelte'
git commit -m "feat(admin): A10's type scale, on Tailwind's own steps"
```

---

## Task 3: The two sweeps the new ladder forces

Retuning the default steps rescales both surfaces (spec §2.3). Two mechanical passes, together because they share one verification: the suite.

**Files:**

- Modify: every `.svelte` under `src/routes/(portal)/` and `src/lib/components/portal/` using a type utility (~48 utilities)
- Modify: `src/routes/(admin)/admin/**/*.svelte` where `text-xs` meant "small"

- [ ] **Step 1: Bump the portal one step**

`app.css` is imported by the *root* layout, so the portal shares the ladder; left alone, public trust-page prose renders at 12.5px. Move each portal type utility up one step:

- `text-sm` → `text-base` (body copy, ~40 occurrences)
- `text-xs` → `text-sm` (3 occurrences)
- `text-lg` → `text-xl`, `text-xl` → `text-2xl` — **except** a `PageHeader size="lg"`, which already uses `text-3xl` and stays.
- `src/routes/(portal)/subprocessors/+page.svelte`'s `text-[11px]` → `text-xs`.

Find them with:

```bash
grep -rn 'text-\(xs\|sm\|base\|lg\|xl\)\b' 'src/routes/(portal)' src/lib/components/portal
```

- [ ] **Step 2: Sweep the admin `text-xs` call sites**

`text-xs` now means micro-label (10px). Forty-seven admin call sites used it for "small". Review each: a **table head, `dl` term or uppercase tracking label** keeps `text-xs`; everything else — the theme buttons, the staff role chip, the audit-sink `!` marker, field hints, helper text — becomes `text-sm`.

```bash
grep -rn 'text-xs' 'src/routes/(admin)' src/lib/components/admin src/lib/components/ui
```

- [ ] **Step 3: Check types and lint**

Run: `pnpm check && pnpm lint`
Expected: clean.

- [ ] **Step 4: Run the whole suite**

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: PASS throughout. This phase changes no behaviour, so a red spec here is a real regression, not an expected update.

- [ ] **Step 5: Look at both surfaces**

Run `pnpm dev` and open `/en` and `/en/admin` at 1440×900 in light and dark. The console should read denser and the portal's own call sites should not have shrunk. This step is a judgement, not an assertion, and it did not catch that the shared `ui/` primitives the portal renders shrank with the ladder — a later review did. Spec §2.3 consequence 1 now records that as accepted rather than as a claim this step is checking.

- [ ] **Step 6: Commit**

```bash
npx prettier --write 'src/routes/(portal)' 'src/routes/(admin)' src/lib/components
git add src/routes src/lib/components
git commit -m "refactor(ui): follow the retuned type ladder on both surfaces"
```

---

## Task 4: Icons, and Button and Badge

**Files:**

- Modify: `package.json`
- Modify: `src/lib/components/ui/Button.svelte`
- Modify: `src/lib/components/ui/Badge.svelte`

**Interfaces:**

- Produces: `Button` emits `data-variant={variant}` — Phase 3's "one filled button per page" assertion selects `[data-variant="primary"]`, so the attribute is not decorative. `Badge` gains `icon?: Component` (a Lucide icon component), rendered at 12px before the label.

- [ ] **Step 1: Add the dependency**

```bash
pnpm add @lucide/svelte
```

Confirm `pnpm check` still passes and that nothing was added to `dependencies` that belongs in `devDependencies` — this one is a runtime import and belongs in `dependencies`.

- [ ] **Step 2: Rework `Button`'s variant table**

Replace the `VARIANT` and `SIZE` maps and the class derivation in `src/lib/components/ui/Button.svelte`:

```svelte
	const VARIANT = {
		primary: 'bg-accent text-accent-ink hover:bg-accent-hover active:bg-accent-hover',
		secondary:
			'border border-line-strong bg-panel text-ink hover:bg-panel-muted active:bg-line',
		// A10: destructive is outlined until pressed, and fills only on :active,
		// so it can never be hit by muscle memory aimed at a filled button.
		danger:
			'border border-danger bg-panel text-danger hover:bg-danger-surface active:bg-danger active:text-accent-ink',
		ghost: 'text-ink-muted hover:bg-panel-muted hover:text-ink active:bg-line'
	};

	const SIZE = { sm: 'px-2 py-1 text-xs', md: 'px-3 py-1.5 text-sm' };

	// A muted fill rather than `opacity-50`: a translucent button over a tinted
	// row reads as a rendering artefact, and A10 draws it as a flat fill.
	let classes = $derived(
		`inline-flex items-center gap-1.5 rounded-md ${VARIANT[variant]} ${SIZE[size]}` +
			' disabled:border-line disabled:bg-panel-muted disabled:text-ink-faint' +
			(className ? ` ${className}` : '')
	);
```

Note `font-medium` leaves the class list — the weight now rides on the type step (Task 2).

- [ ] **Step 3: Emit `data-variant`**

On both branches of the `{#if href}`, before `{...rest}` so a call site can still override it:

```svelte
{#if href}
	<a data-variant={variant} {href} {...rest as HTMLAnchorAttributes} class={classes}>
		{@render children()}
	</a>
{:else}
	<button data-variant={variant} {...rest as HTMLButtonAttributes} class={classes}>
		{@render children()}
	</button>
{/if}
```

- [ ] **Step 4: Give `Badge` its glyph**

In `src/lib/components/ui/Badge.svelte`, add the prop and render it:

```svelte
	import type { Component } from 'svelte';

	let {
		tone = 'neutral',
		icon = null,
		class: className = '',
		children,
		...rest
	}: {
		tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
		/**
		 * A10: every non-neutral badge carries a glyph, because these screens get
		 * printed into audit packs in monochrome and because amber and red
		 * converge under deuteranopia. `Active` and `Pending` pass a dot instead,
		 * deliberately — they are the highest-frequency states, and a dot reads as
		 * "a light is on" rather than as an assertion.
		 */
		icon?: Component | null;
		children: import('svelte').Snippet;
	} & HTMLAttributes<HTMLSpanElement> = $props();
```

and inside the `<span>`, before the children:

```svelte
	{#if icon}
		{@const Glyph = icon}
		<!-- aria-hidden: the label beside it already says the state, and a
		     duplicate announcement is worse than none. -->
		<Glyph size={12} class="mr-1 shrink-0" aria-hidden="true" />
	{/if}
```

Change the span's own classes from `px-2 py-0.5 text-xs font-medium` to `px-2 py-0.5 text-sm` — 10px is a micro-label, and a badge is not one.

- [ ] **Step 5: Check and lint**

Run: `pnpm check && pnpm lint`
Expected: clean. `svelte-check` will flag any call site passing `font-medium` expecting it to matter; leave those, they are harmless.

- [ ] **Step 6: Run the e2e suite**

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e
```

Expected: PASS. Badges and buttons appear in nearly every spec; this is the check that the class rework changed nothing selectable.

- [ ] **Step 7: Commit**

```bash
npx prettier --write src/lib/components/ui/Button.svelte src/lib/components/ui/Badge.svelte package.json
git add package.json pnpm-lock.yaml src/lib/components/ui
git commit -m "feat(ui): pressed and disabled states, badge glyphs, and data-variant"
```

---

## Task 5: The three status badges

A10 shows fifteen states across four domains. They do **not** become one component over a union of everything: each domain keeps an exhaustive `Record`, which is what makes a sixteenth state a compile error rather than a raw enum string in a neutral pill (spec §6.1).

**Files:**

- Modify: `src/lib/components/admin/GrantStateBadge.svelte`
- Create: `src/lib/components/admin/RequestStateBadge.svelte`
- Create: `src/lib/components/admin/ContentStateBadge.svelte`
- Modify: `src/lib/nda-types.ts`
- Modify: `messages/en.json`, `messages/de.json`

**Interfaces:**

- Produces:
  - `src/lib/nda-types.ts`: `GRANT_DISPLAY_STATES = [...GRANT_STATES, 'blocked'] as const` and `type GrantDisplayState = (typeof GRANT_DISPLAY_STATES)[number]`. **`GRANT_STATES` itself is unchanged** — spec §4 requires that there be no stored `blocked`, and widening the stored enum would ripple into every exhaustive switch over it.
  - `GrantStateBadge` prop type becomes `state: GrantDisplayState`. Phase 3 produces `blocked`; nothing does in phase 1, and that is fine — the badge is ready before its producer.
  - `RequestStateBadge` takes `{ status: AccessRequestStatus; decidedByStaffId: string | null; waitingHours?: number }` and derives its own reading. Not `state: string`: the derivation is the point, and a caller that passes a pre-computed label will get it wrong somewhere.
  - `ContentStateBadge` takes `state: 'draft' | 'published' | 'untranslated'`.

- [ ] **Step 1: Widen the display union only**

Append to `src/lib/nda-types.ts`, directly after `GrantState`:

```ts
/**
 * What a grant's row may *say*, which is not what the database stores.
 *
 * `blocked` is derived at read time — a live grant whose required agreement has
 * no effective version under the currently enabled locales (spec §4). It is not
 * a member of `GRANT_STATES` and must not become one: `recordRequirements`
 * refuses a decision whose agreement cannot render, so no row is ever written
 * in this state. It is a reading of two tables, and widening the stored enum
 * would invite a writer.
 */
export const GRANT_DISPLAY_STATES = [...GRANT_STATES, 'blocked'] as const;
export type GrantDisplayState = (typeof GRANT_DISPLAY_STATES)[number];
```

- [ ] **Step 2: Add the message strings**

To `messages/en.json`:

```json
	"admin_grant_state_blocked": "Blocked",
	"admin_request_state_unverified": "Unverified",
	"admin_request_state_auto_approved": "Auto-approved",
	"admin_request_state_pending_aged": "Pending {days} d",
	"admin_content_state_draft": "Draft",
	"admin_content_state_published": "Published",
	"admin_content_state_untranslated": "Untranslated"
```

and to `messages/de.json`, using A9's own German where it supplies it:

```json
	"admin_grant_state_blocked": "Blockiert",
	"admin_request_state_unverified": "Nicht bestätigt",
	"admin_request_state_auto_approved": "Automatisch genehmigt",
	"admin_request_state_pending_aged": "Offen seit {days} T",
	"admin_content_state_draft": "Entwurf",
	"admin_content_state_published": "Veröffentlicht",
	"admin_content_state_untranslated": "Nicht übersetzt"
```

Run `pnpm paraglide:compile` so `m.admin_grant_state_blocked` exists before the components reference it.

- [ ] **Step 3: Extend `GrantStateBadge`**

Both maps stay exhaustive `Record<GrantDisplayState, …>`, and a third joins them:

```svelte
	import { CircleCheck, CircleSlash, Clock, TriangleAlert } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { GrantDisplayState } from '$lib/nda-types';

	let { state, ...rest }: { state: GrantDisplayState } & HTMLAttributes<HTMLSpanElement> =
		$props();

	const LABEL: Record<GrantDisplayState, () => string> = {
		active: () => m.admin_grant_state_active(),
		expired: () => m.admin_grant_state_expired(),
		revoked: () => m.admin_grant_state_revoked(),
		pending_acceptance: () => m.admin_grant_state_pending_acceptance(),
		unaccepted: () => m.admin_grant_state_unaccepted(),
		blocked: () => m.admin_grant_state_blocked()
	};

	const TONE: Record<GrantDisplayState, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		active: 'ok',
		expired: 'neutral',
		revoked: 'danger',
		pending_acceptance: 'warn',
		unaccepted: 'warn',
		blocked: 'danger'
	};

	/**
	 * `null` for `active`, deliberately: A10 gives the two highest-frequency
	 * states a dot rather than a glyph, because a dot reads as "a light is on"
	 * rather than as an assertion. `Badge` renders the dot when no icon is given.
	 */
	const GLYPH: Record<GrantDisplayState, Component | null> = {
		active: null,
		expired: null,
		revoked: CircleSlash,
		pending_acceptance: Clock,
		unaccepted: Clock,
		blocked: TriangleAlert
	};
</script>

<Badge tone={TONE[state]} icon={GLYPH[state]} {...rest}>{LABEL[state]()}</Badge>
```

`CircleCheck` is imported for `ContentStateBadge` in Step 5, not here — drop it from this file's import if the linter objects.

- [ ] **Step 4: Create `RequestStateBadge`**

```svelte
<script lang="ts">
	import { CircleCheck, CircleSlash, CircleX, Clock } from '@lucide/svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { AccessRequestStatus } from '$lib/access-types';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * A request's reading, derived here rather than at each call site.
	 *
	 * Two derivations, both from columns that already exist:
	 *
	 * - **auto-approved.** `verify.ts`'s rule path sets `decidedAt` but never
	 *   `decidedByStaffId`; a staff decision sets both. So a decided request with
	 *   no staff id is exactly one a rule decided (spec §8.5.4) — no new column,
	 *   and it covers A2's rule-denied row too.
	 * - **aged pending.** A2: a pending request turns amber once it has waited
	 *   more than one working day.
	 *
	 * There is deliberately no `withdrawn`. A2 draws one, but no such status
	 * exists and none is being invented as a badge (spec §8.5.3).
	 */
	let {
		status,
		decidedByStaffId,
		waitingHours = 0,
		...rest
	}: {
		status: AccessRequestStatus;
		decidedByStaffId: string | null;
		waitingHours?: number;
	} & HTMLAttributes<HTMLSpanElement> = $props();

	const byRule = $derived(
		(status === 'approved' || status === 'denied') && decidedByStaffId === null
	);
	const aged = $derived(status === 'pending' && waitingHours > 24);

	const TONE: Record<AccessRequestStatus, 'ok' | 'neutral' | 'danger' | 'warn' | 'info'> = {
		unverified: 'neutral',
		pending: 'neutral',
		info_requested: 'warn',
		approved: 'ok',
		denied: 'danger'
	};

	const GLYPH: Record<AccessRequestStatus, Component | null> = {
		unverified: null,
		// A dot, like `active` — pending is the other high-frequency state.
		pending: null,
		info_requested: Clock,
		approved: CircleCheck,
		denied: CircleX
	};

	const LABEL: Record<AccessRequestStatus, () => string> = {
		unverified: () => m.admin_request_state_unverified(),
		pending: () => m.admin_request_status_pending(),
		info_requested: () => m.admin_request_status_info_requested(),
		approved: () => m.admin_request_status_approved(),
		denied: () => m.admin_request_status_denied()
	};

	let tone = $derived(byRule && status === 'approved' ? 'info' : aged ? 'warn' : TONE[status]);
	let icon = $derived(aged ? Clock : byRule && status === 'denied' ? CircleSlash : GLYPH[status]);
	let label = $derived(
		byRule && status === 'approved'
			? m.admin_request_state_auto_approved()
			: aged
				? m.admin_request_state_pending_aged({ days: Math.floor(waitingHours / 24) })
				: LABEL[status]()
	);
</script>

<Badge {tone} {icon} {...rest}>{label}</Badge>
```

- [ ] **Step 5: Create `ContentStateBadge`**

```svelte
<script lang="ts">
	import { CircleCheck, Globe } from '@lucide/svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/** Publication and translation state, for the content editors (A6, A10). */
	type ContentState = 'draft' | 'published' | 'untranslated';

	let { state, ...rest }: { state: ContentState } & HTMLAttributes<HTMLSpanElement> = $props();

	const LABEL: Record<ContentState, () => string> = {
		draft: () => m.admin_content_state_draft(),
		published: () => m.admin_content_state_published(),
		untranslated: () => m.admin_content_state_untranslated()
	};

	const TONE: Record<ContentState, 'neutral' | 'ok' | 'warn'> = {
		draft: 'neutral',
		published: 'ok',
		untranslated: 'warn'
	};

	const GLYPH: Record<ContentState, Component | null> = {
		draft: null,
		published: CircleCheck,
		untranslated: Globe
	};
</script>

<Badge tone={TONE[state]} icon={GLYPH[state]} {...rest}>{LABEL[state]()}</Badge>
```

- [ ] **Step 6: Add the dot `Badge` renders without an icon**

A10 gives `Active` and `Pending` a dot. In `Badge.svelte`, render one when `icon` is null and the tone is not neutral:

```svelte
	{#if icon}
		{@const Glyph = icon}
		<Glyph size={12} class="mr-1 shrink-0" aria-hidden="true" />
	{:else if tone !== 'neutral'}
		<span class="mr-1.5 size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
	{/if}
```

- [ ] **Step 7: Check, lint, and run the suite**

```bash
pnpm check && pnpm lint
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e tests/e2e/admin-requests.spec.ts
```

Expected: clean and PASS. `GrantStateBadge`'s call sites (grants list, requester page, company page) compile unchanged, because `GrantState` widens to `GrantDisplayState` covariantly.

- [ ] **Step 8: Commit**

```bash
npx prettier --write src/lib/components/admin src/lib/nda-types.ts messages
git add src/lib/components/admin src/lib/nda-types.ts messages
git commit -m "feat(admin): one exhaustive status badge per domain, with A10's glyphs"
```

---

## Task 6: Field, Input, EmptyState, ScopeSummary, LocaleTabs

Five small additive diffs. One commit, because none is independently reviewable and all five are the same kind of change.

**Files:**

- Modify: `src/lib/components/ui/Input.svelte`, `Field.svelte`, `EmptyState.svelte`
- Modify: `src/lib/components/admin/ScopeSummary.svelte`, `LocaleTabs.svelte`
- Modify: `messages/en.json`, `messages/de.json`

**Interfaces:**

- Produces: `Input` gains `mono?: boolean`; `Field` renders a `TriangleAlert` beside `error`; `EmptyState` gains `icon?: Component | null` and `title?: string | null`; `ScopeSummary` gains `change?: { href: string } | null`; `LocaleTabs`'s `translated` prop is replaced by `completeness: (locale: string) => { missing: number; total: number }`.

- [ ] **Step 1: `Input`'s mono variant**

A10's fifth field is "mono — compared, not read": dates, slugs, hex, priorities. Add the prop and append the class:

```svelte
	let {
		invalid = false,
		mono = false,
		class: className = '',
		value = $bindable(),
		...rest
	}: HTMLInputAttributes & { invalid?: boolean; mono?: boolean; value?: string | number } =
		$props();
```

and in the class string, after the border branch: `{mono ? ' font-mono' : ''}`.

- [ ] **Step 2: `Field`'s error glyph**

A10 draws the warning glyph beside "Not a valid domain". Add `import { TriangleAlert } from '@lucide/svelte';` to the script block, then replace the error line:

```svelte
	{#if error}
		<span class="flex items-center gap-1 text-sm text-danger">
			<TriangleAlert size={13} class="shrink-0" aria-hidden="true" />
			{error}
		</span>
	{/if}
```

- [ ] **Step 3: `EmptyState`'s icon and title**

A10's full treatment is icon, title, body, secondary action. `children` already carries the action. Add `import type { Component } from 'svelte';`, then:

```svelte
	let {
		message,
		icon = null,
		title = null,
		children = null,
		...rest
	}: {
		message: string;
		icon?: Component | null;
		title?: string | null;
		children?: import('svelte').Snippet | null;
	} & Omit<HTMLAttributes<HTMLDivElement>, 'children'> = $props();
```

```svelte
<div {...rest} class="grid justify-items-center gap-3 px-4 py-10 text-center">
	{#if icon}
		{@const Glyph = icon}
		<Glyph size={24} class="text-ink-faint" aria-hidden="true" />
	{/if}
	{#if title}<p class="text-lg text-ink">{title}</p>{/if}
	<p class="max-w-sm text-base text-ink-muted">{message}</p>
	{#if children}{@render children()}{/if}
</div>
```

Both new props default to null, so all existing call sites — including the portal's `access-empty`, whose test id is asserted — render exactly as before.

- [ ] **Step 4: `ScopeSummary`'s icon and Change action**

Add a leading `Layers` glyph inside the existing chip, and:

```svelte
	{#if change}
		<a href={change.href} class="ml-2 text-accent underline underline-offset-4">
			{m.admin_change()}
		</a>
	{/if}
```

Add `admin_change` to both catalogs (`"Change"` / `"Ändern"`).

- [ ] **Step 5: `LocaleTabs`'s completeness annotation**

A6 and A10 show `English · en` with a check, `Deutsch · de` with "2 fields missing", `Français · fr` with "empty". Replace the boolean prop:

```svelte
	let {
		locales,
		initial,
		completeness,
		children
	}: {
		locales: readonly string[];
		initial: string;
		/**
		 * How much of a locale is filled in. Replaces the old `translated`
		 * boolean: A10 distinguishes "empty" from "2 fields missing", and a
		 * boolean cannot say which — a locale one field short looked identical to
		 * one nobody had opened.
		 */
		completeness: (locale: string) => { missing: number; total: number };
		children: import('svelte').Snippet<[string]>;
	} = $props();
```

and in the tab button, replacing the `•`:

```svelte
			{#each locales as locale (locale)}
				{@const state = completeness(locale)}
				<button …>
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
				</button>
			{/each}
```

The comment about every pane staying mounted is **load-bearing and stays** — with one form spanning every locale, an unmounted pane posts no fields and saving blanks the locales nobody opened.

- [ ] **Step 6: Update the six `LocaleTabs` call sites**

Each currently passes `translated={(locale) => …}`. Find them and convert:

```bash
grep -rn 'LocaleTabs' 'src/routes/(admin)'
```

Each call site knows its own fields, so `completeness` counts the ones it renders. Where a call site only knows "is there a translation row at all", return `{ missing: row ? 0 : 1, total: 1 }` — which reproduces today's behaviour exactly and can be refined when that screen is rebuilt in phase 5.

- [ ] **Step 7: Add the message strings**

`messages/en.json`: `"admin_locale_empty": "empty"`, `"admin_locale_fields_missing": "{count} fields missing"`.
`messages/de.json`: `"admin_locale_empty": "leer"`, `"admin_locale_fields_missing": "{count} Felder fehlen"`.

Run `pnpm paraglide:compile`.

- [ ] **Step 8: Check, lint, run the content specs**

```bash
pnpm check && pnpm lint
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e tests/e2e/admin-content.spec.ts tests/e2e/admin-documents.spec.ts tests/e2e/portal.spec.ts
```

Expected: PASS. `locale-tab-{locale}` test ids are unchanged.

- [ ] **Step 9: Commit**

```bash
npx prettier --write src/lib/components messages 'src/routes/(admin)'
git add src/lib/components messages src/routes
git commit -m "feat(ui): mono fields, error glyphs, richer empty states, locale completeness"
```

---

## Task 7: Notice, SegmentedFilter, StatCard

The three genuinely new primitives. Nothing consumes them yet — they are consumed by phases 3–5 — so this task's verification is the states sheet in Task 10, and the discipline is that each has exactly the props its A-numbered consumers need and no more.

**Files:**

- Create: `src/lib/components/ui/Notice.svelte`, `SegmentedFilter.svelte`, `StatCard.svelte`

**Interfaces:**

- Produces:
  - `Notice`: `{ tone: 'info' | 'warn' | 'danger'; title: string; action?: { href: string; label: string } | null; children: Snippet }`
  - `SegmentedFilter`: `{ segments: readonly { value: string; label: string; count?: number | null; href: string }[]; active: string }`
  - `StatCard`: `{ label: string; value: string | number; tone?: 'neutral' | 'accent' | 'warn' | 'danger'; detail?: string | null; href?: string | null; icon?: Component | null }`

- [ ] **Step 1: `Notice`**

```svelte
<script lang="ts">
	import { CircleCheck, TriangleAlert } from '@lucide/svelte';
	import type { Component } from 'svelte';

	/**
	 * A10's tinted block. The workhorse of the redesign: A1's needs-attention
	 * rows, A4's blocked sub-row, A6's untranslated banner, A8's secret reveal.
	 *
	 * A block, never a modal — A8 gives the reason and it generalises: a modal
	 * would be the only path to what it holds, and closing it by accident would
	 * lose it.
	 */
	let {
		tone,
		title,
		action = null,
		children
	}: {
		tone: 'info' | 'warn' | 'danger';
		title: string;
		action?: { href: string; label: string } | null;
		children: import('svelte').Snippet;
	} = $props();

	const SURFACE = {
		info: 'border-accent/30 bg-accent-surface',
		warn: 'border-warn/30 bg-warn-surface',
		danger: 'border-danger/30 bg-danger-surface'
	};

	const INK = { info: 'text-accent', warn: 'text-warn', danger: 'text-danger' };

	const GLYPH: Record<'info' | 'warn' | 'danger', Component> = {
		info: CircleCheck,
		warn: TriangleAlert,
		danger: TriangleAlert
	};
</script>

<div class="flex items-start gap-3 rounded-md border px-4 py-3 {SURFACE[tone]}">
	{@const Glyph = GLYPH[tone]}
	<Glyph size={16} class="mt-0.5 shrink-0 {INK[tone]}" aria-hidden="true" />

	<div class="grid gap-1">
		<p class="text-lg {INK[tone]}">{title}</p>
		<div class="text-base text-ink-muted">{@render children()}</div>
	</div>

	{#if action}
		<a
			href={action.href}
			class="ml-auto shrink-0 text-base whitespace-nowrap {INK[tone]} underline underline-offset-4"
		>
			{action.label} →
		</a>
	{/if}
</div>
```

- [ ] **Step 2: `SegmentedFilter`**

```svelte
<script lang="ts">
	/**
	 * A10's pill group. **Links carrying a query parameter, not client state**
	 * (spec §6.2): a filtered view is then shareable, survives a reload, and
	 * renders without JavaScript.
	 *
	 * Counts arrive from the server for the same reason. TanStack's faceted
	 * counts exist only once JS has run, and the mockups draw these numbers as
	 * part of the page.
	 *
	 * `href` is built by the caller with `localizePath`, never `resolve` — the
	 * locale prefix is stripped by `hooks.ts`'s reroute, so a prefixed path is
	 * not a route id.
	 */
	let {
		segments,
		active
	}: {
		segments: readonly { value: string; label: string; count?: number | null; href: string }[];
		active: string;
	} = $props();
</script>

<div class="inline-flex items-center gap-1 rounded-full border border-line bg-panel p-1">
	{#each segments as segment (segment.value)}
		{@const selected = segment.value === active}
		<a
			href={segment.href}
			data-testid="segment-{segment.value}"
			aria-current={selected ? 'true' : undefined}
			class="flex items-center gap-1.5 rounded-full px-3 py-1 text-sm
				{selected ? 'bg-accent text-accent-ink' : 'text-ink-muted hover:bg-panel-muted'}"
		>
			{segment.label}
			{#if segment.count !== null && segment.count !== undefined}
				<span class="tabular {selected ? 'text-accent-ink/80' : 'text-ink-faint'}">
					{segment.count}
				</span>
			{/if}
		</a>
	{/each}
</div>
```

- [ ] **Step 3: `StatCard`**

```svelte
<script lang="ts">
	import type { Component } from 'svelte';

	/**
	 * A1's KPI tile. `tone` is the tile's *severity*, not its subject: A1 fills
	 * only the tile carrying work ("waiting for a decision") and tints the two
	 * that report a problem, so a glance at the row says whether anything needs
	 * a person.
	 */
	let {
		label,
		value,
		tone = 'neutral',
		detail = null,
		href = null,
		icon = null
	}: {
		label: string;
		value: string | number;
		tone?: 'neutral' | 'accent' | 'warn' | 'danger';
		detail?: string | null;
		href?: string | null;
		icon?: Component | null;
	} = $props();

	const SURFACE = {
		neutral: 'border-line bg-panel text-ink',
		accent: 'border-accent bg-accent text-accent-ink',
		warn: 'border-warn/30 bg-warn-surface text-warn',
		danger: 'border-danger/30 bg-danger-surface text-danger'
	};

	const DETAIL = {
		neutral: 'text-ink-muted',
		accent: 'text-accent-ink/80',
		warn: 'text-warn',
		danger: 'text-danger'
	};
</script>

<svelte:element
	this={href ? 'a' : 'div'}
	{href}
	class="grid content-start gap-2 rounded-md border px-4 py-3 {SURFACE[tone]}"
>
	<div class="flex items-start gap-2">
		<span class="text-lg">{label}</span>
		{#if icon}
			{@const Glyph = icon}
			<Glyph size={14} class="ml-auto shrink-0 opacity-70" aria-hidden="true" />
		{/if}
	</div>

	<span class="text-2xl tabular">{value}</span>
	{#if detail}<span class="text-base {DETAIL[tone]}">{detail}</span>{/if}
</svelte:element>
```

- [ ] **Step 4: Check and lint**

Run: `pnpm check && pnpm lint`
Expected: clean. `svelte-check` will warn that the three components are unused; that is expected until Task 10 renders them.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/lib/components/ui
git add src/lib/components/ui
git commit -m "feat(ui): Notice, SegmentedFilter and StatCard"
```

---

## Task 8: TanStack under `DataTable`, with the props unchanged

The swap that upgrades 16 call sites at once. Its whole discipline is that **no call site changes and no test changes** — if a spec goes red here, the swap is wrong (spec §5.2).

**Files:**

- Modify: `package.json`
- Create: `src/lib/admin/table.ts`
- Modify: `src/lib/components/admin/DataTable.svelte`
- Create: `tests/e2e/admin-primitives.spec.ts`

**Interfaces:**

- Consumes: `createTable`, `tableFeatures`, `columnFilteringFeature`, `globalFilteringFeature`, `createFilteredRowModel` from `@tanstack/svelte-table`.
- Produces: `src/lib/admin/table.ts` exports `TABLE_FEATURES` (the shared `tableFeatures({…})` object) and `type AdminColumn = { key: string; header: string }`. `DataTable`'s public props are **unchanged**: `rows`, `columns`, `searchText`, `cell`, `testIdPrefix`.

- [ ] **Step 1: Write the failing test**

The repo has no DOM test harness, so this is a Playwright test. Create `tests/e2e/admin-primitives.spec.ts`:

```ts
import { expect, test } from '@playwright/test';
import { signInAsAdmin } from './fixtures';

/**
 * A no-JS operator must still get a table. `DataTable` renders through
 * TanStack from phase 1, and TanStack is a client library — so the property
 * that matters is that the row model is built during SSR and lands in the
 * server HTML, not that it appears after hydration (spec §5.1).
 *
 * `javaScriptEnabled` is a context option, so this lives in its own describe
 * block with its own `test.use`.
 */
test.describe('with JavaScript disabled', () => {
	test.use({ javaScriptEnabled: false });

	test('a list page still renders its rows', async ({ page }) => {
		await signInAsAdmin(page);
		await page.goto('/en/admin/documents');

		// The header proves the table rendered; a row proves the row model did.
		await expect(page.getByRole('columnheader').first()).toBeVisible();
		await expect(page.locator('tbody tr').first()).toBeVisible();
	});
});
```

- [ ] **Step 2: Run it to verify it passes for the wrong reason, then keep it**

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e tests/e2e/admin-primitives.spec.ts
```

Expected: **PASS** — today's `DataTable` is plain markup, so no-JS rendering already works. That is the point: this test is written *before* the swap so it can fail *after* one that breaks it. Note in the commit message that it is a regression guard, not a new capability.

- [ ] **Step 3: Add the dependency**

```bash
pnpm add @tanstack/svelte-table
```

- [ ] **Step 4: Create the shared features object**

```ts
import {
	columnFilteringFeature,
	createFilteredRowModel,
	filterFn_includesString,
	globalFilteringFeature,
	tableFeatures
} from '@tanstack/svelte-table';

/**
 * The console's table features, declared once.
 *
 * v9 makes features opt-in, and the row-model slot follows its prerequisite
 * feature in the same call — `filteredRowModel` is what `globalFilteringFeature`
 * needs to do anything. Declaring this per call site would mean sixteen chances
 * to forget one.
 *
 * Sorting and pagination are **deliberately absent**. Sorting arrives with the
 * screens that draw a sortable header (phases 4–5), and pagination must never
 * arrive at all for `/admin/audit`: that page is keyset-paginated on `seq`, and
 * switching on `rowPaginationFeature` there would pull 1,204 events into the
 * payload while looking like an improvement (spec §5.1).
 */
export const TABLE_FEATURES = tableFeatures({
	columnFilteringFeature,
	globalFilteringFeature,
	filteredRowModel: createFilteredRowModel(),
	filterFns: { includesString: filterFn_includesString }
});

/** A column as the 16 existing call sites declare one. */
export interface AdminColumn {
	key: string;
	header: string;
}
```

- [ ] **Step 5: Swap `DataTable`'s internals**

Keep every prop. Replace the `$derived` filter with a TanStack instance, and keep rendering through the caller's `cell` snippet rather than `FlexRender` — the call sites' `{#if key === '…'}` chains are converted per screen in phases 4–5, not here.

```svelte
<script lang="ts" generics="Row extends { id: string }">
	import { createTable } from '@tanstack/svelte-table';
	import { TABLE_FEATURES, type AdminColumn } from '$lib/admin/table';
	import Input from '$lib/components/ui/Input.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import { m } from '$lib/paraglide/messages.js';

	let {
		rows,
		columns,
		searchText,
		cell,
		testIdPrefix = 'row'
	}: {
		rows: readonly Row[];
		columns: readonly AdminColumn[];
		searchText: (row: Row) => string;
		cell: import('svelte').Snippet<[Row, string]>;
		testIdPrefix?: string;
	} = $props();

	let query = $state('');

	// One display column per caller column. The cell renderer is the caller's
	// snippet, so no `ColumnDef.cell` is needed here — TanStack owns the row
	// model, the caller owns the markup.
	let columnDefs = $derived(columns.map((column) => ({ id: column.key, header: column.header })));

	const table = createTable({
		features: TABLE_FEATURES,
		// Getters, not values: `$effect.pre` must observe the current rune data
		// rather than the value captured at construction.
		get columns() {
			return columnDefs;
		},
		get data() {
			return rows as Row[];
		},
		get state() {
			return { globalFilter: query };
		},
		getRowId: (row) => row.id,
		/**
		 * The caller's `searchText` is the filter, so the cell value is ignored.
		 * Only the first column is eligible: without this the predicate runs once
		 * per column per row and returns the same answer every time.
		 */
		globalFilterFn: (row, _columnId, value) =>
			searchText(row.original).toLowerCase().includes(String(value).trim().toLowerCase()),
		getColumnCanGlobalFilter: (column) => column.id === columns[0]?.key
	});

	let visible = $derived(table.getRowModel().rows);
</script>
```

The markup changes only in the `{#each}`:

```svelte
			{#each visible as row (row.id)}
				<tr
					data-testid="{testIdPrefix}-{row.id}"
					class="border-t border-line hover:bg-panel-muted/60"
				>
					{#each columns as column (column.key)}
						<td class="px-3 py-2.5 align-middle text-ink">
							{@render cell(row.original, column.key)}
						</td>
					{/each}
				</tr>
			{:else}
```

and the result count reads `visible.length` against `rows.length` exactly as before.

- [ ] **Step 6: Check and lint**

Run: `pnpm check && pnpm lint`
Expected: clean. If `createTable`'s generics cannot infer `Row`, annotate the instance as `createTable<typeof TABLE_FEATURES, Row>({ … })` rather than reaching for `any`.

- [ ] **Step 7: Run every spec that touches a table**

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e
```

Expected: PASS, all of it. Sixteen call sites go through this component; the suite is the evidence the swap changed nothing. Pay particular attention to `admin-audit.spec.ts` (the audit table), `facts.spec.ts` and `admin-groups.spec.ts` (row test ids), and `portal.spec.ts` (the portal's subprocessors table, which still uses `DataTable` in this phase — it is decoupled in phase 5, spec §5.2).

- [ ] **Step 8: Commit**

```bash
npx prettier --write src/lib/admin/table.ts src/lib/components/admin/DataTable.svelte tests/e2e/admin-primitives.spec.ts
git add package.json pnpm-lock.yaml src/lib/admin src/lib/components/admin tests/e2e
git commit -m "refactor(admin): TanStack Table under DataTable, with its props unchanged"
```

---

## Task 9: `DataTable`'s four new behaviours

Additive, all four defaulting off, so the 16 call sites stay untouched again.

**Files:**

- Modify: `src/lib/components/admin/DataTable.svelte`
- Modify: `src/lib/admin/table.ts`
- Modify: `tests/e2e/admin-primitives.spec.ts`
- Modify: `messages/en.json`, `messages/de.json`

**Interfaces:**

- Produces: `DataTable` gains `segments?`, `activeSegment?`, `problem?: Snippet<[Row]> | null`, `search?: boolean` (default `true`). `AdminColumn` gains `hideBelow?: 'sm' | 'md' | 'lg'`.

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
/**
 * A10 separates "no data at all" from "no rows match the filter", and gives the
 * reason: keeping the header says the columns still exist and the list is not
 * broken.
 *
 * The assertion is that the refusal **arrives** — never that the data rows are
 * absent. `toHaveCount(0)` is satisfied the instant it is evaluated, before the
 * filter has been applied, so an absence assertion here could not fail.
 */
test('a filter matching nothing keeps the header and says so', async ({ page }) => {
	await signInAsAdmin(page);
	await page.goto('/en/admin/documents');

	await page.getByTestId('document-search').fill('zzzzzz-no-such-document');

	await expect(page.getByTestId('table-no-matches')).toBeVisible();
	await expect(page.getByRole('columnheader').first()).toBeVisible();
});
```

- [ ] **Step 2: Run it to verify it fails**

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e tests/e2e/admin-primitives.spec.ts
```

Expected: FAIL — `table-no-matches` does not exist; today a filtered-empty table renders the generic `EmptyState` and loses nothing, but says the wrong thing.

- [ ] **Step 3: Add the messages**

`messages/en.json`: `"admin_no_matches": "No entries match {query}"`, `"admin_clear_search": "clear search"`.
`messages/de.json`: `"admin_no_matches": "Keine Einträge passen zu {query}"`, `"admin_clear_search": "Suche zurücksetzen"`.

Run `pnpm paraglide:compile`.

- [ ] **Step 4: Add the four props**

```svelte
	let {
		rows,
		columns,
		searchText,
		cell,
		testIdPrefix = 'row',
		segments = null,
		activeSegment = '',
		problem = null,
		search = true
	}: {
		rows: readonly Row[];
		columns: readonly AdminColumn[];
		searchText: (row: Row) => string;
		cell: import('svelte').Snippet<[Row, string]>;
		testIdPrefix?: string;
		/** A1's embedded table has none; A2 and A4 do. */
		segments?: readonly { value: string; label: string; count?: number | null; href: string }[] | null;
		activeSegment?: string;
		/**
		 * A4's full-width row beneath its own row: *a problem that stops a grant
		 * working gets its own full-width row directly under the grant it belongs
		 * to — never a red sentence squeezed into a cell.* Rendered only when the
		 * snippet emits something.
		 */
		problem?: import('svelte').Snippet<[Row]> | null;
		/** A1 embeds a table with no filter; A5 filters server-side. */
		search?: boolean;
	} = $props();
```

- [ ] **Step 5: Render segments, the optional search box, and the two empties**

Two imports first — `import SegmentedFilter from '$lib/components/ui/SegmentedFilter.svelte';` and `HIDE_BELOW` alongside the existing `TABLE_FEATURES, type AdminColumn` import from `$lib/admin/table`. Then, above the table wrapper:

```svelte
{#if segments || search}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		{#if segments}
			<SegmentedFilter {segments} active={activeSegment} />
		{/if}
		{#if search}
			<Input
				data-testid="{testIdPrefix}-search"
				bind:value={query}
				placeholder={m.admin_search()}
				class="w-64"
			/>
		{/if}
		<span class="text-xs text-ink-muted tabular">
			{m.admin_result_count({ count: visible.length, total: rows.length })}
		</span>
	</div>
{/if}
```

and in the `{:else}` of the row loop, branch on *why* it is empty:

```svelte
			{:else}
				<tr class="border-t border-line">
					<td colspan={columns.length}>
						{#if rows.length > 0}
							<!-- Filtered-empty. The header above stays, which is A10's
							     point: it says the columns still exist and the list is not
							     broken. -->
							<p data-testid="table-no-matches" class="px-4 py-6 text-center text-base text-ink-muted">
								{m.admin_no_matches({ query })}
								<button type="button" class="text-accent underline underline-offset-4" onclick={() => (query = '')}>
									{m.admin_clear_search()}
								</button>
							</p>
						{:else}
							<EmptyState message={m.admin_no_entries()} />
						{/if}
					</td>
				</tr>
```

- [ ] **Step 6: Render the problem sub-row**

Inside the row loop, after the `</tr>`:

```svelte
				{#if problem}
					<!-- `-problem`, not the row's own id: `DataTable` composes row ids as
					     `{testIdPrefix}-{row.id}` with no `-row-` segment, so reusing it
					     would make every existing row assertion a strict-mode violation
					     across four spec files. -->
					<tr data-testid="{testIdPrefix}-{row.id}-problem" class="border-t border-line">
						<td colspan={columns.length} class="px-3 py-2.5">{@render problem(row.original)}</td>
					</tr>
				{/if}
```

- [ ] **Step 7: Add the column breakpoint**

In `src/lib/admin/table.ts`:

```ts
export interface AdminColumn {
	key: string;
	header: string;
	/**
	 * The viewport below which the column is not rendered — A9: "the columns
	 * Firma and Erteilt move into the detail view".
	 *
	 * CSS, not TanStack's column visibility, and deliberately: visibility there
	 * is JS state, so a no-JS narrow viewport would get every column and a
	 * horizontally broken table (spec §5.1). The breakpoint is declared here and
	 * emitted as a class.
	 */
	hideBelow?: 'sm' | 'md' | 'lg';
}

/** The class that hides a column below its breakpoint. Static strings, because
 *  Tailwind cannot see a class assembled at runtime. */
export const HIDE_BELOW: Record<'sm' | 'md' | 'lg', string> = {
	sm: 'hidden sm:table-cell',
	md: 'hidden md:table-cell',
	lg: 'hidden lg:table-cell'
};
```

Apply it to both the `<th>` and the `<td>`:

```svelte
					<th class="… {column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}">
```

- [ ] **Step 8: Run the new test, then the suite**

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e tests/e2e/admin-primitives.spec.ts && pnpm test:e2e
```

Expected: the filtered-empty test PASSES, and everything else stays green — all four props default off.

- [ ] **Step 9: Commit**

```bash
npx prettier --write src/lib/admin/table.ts src/lib/components/admin/DataTable.svelte tests/e2e/admin-primitives.spec.ts messages
git add src/lib/admin src/lib/components/admin tests/e2e messages
git commit -m "feat(admin): segments, filtered-empty, problem sub-rows and column breakpoints"
```

---

## Task 10: The states sheet

A10 as a live page, rendering the real components, so a drifted primitive is visible in one place rather than on whichever screen nobody re-checked. Dev-only: not in the nav, not in the production bundle, no auth surface added (spec §9.9).

**Files:**

- Create: `src/routes/(admin)/admin/_states/+page.server.ts`
- Create: `src/routes/(admin)/admin/_states/+page.svelte`
- Modify: `tests/e2e/admin-primitives.spec.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
/**
 * The states sheet is a development reference and must not exist in a built
 * server. The e2e suite runs against `build/index.js`, so this asserts the
 * production behaviour — which is the half that matters, and the half a dev
 * server cannot check.
 */
test('the states sheet is absent from a production build', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.goto('/en/admin/_states');

	expect(response?.status()).toBe(404);
});
```

- [ ] **Step 2: Make the test able to fail before trusting it**

Against a repo with no such route, this test passes on SvelteKit's own 404 — a vacuous pass that proves nothing about the guard. So create the route **unguarded** first:

```ts
// src/routes/(admin)/admin/_states/+page.server.ts — temporary, replaced in Step 3
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({});
```

with a one-line `+page.svelte` (`<p>states</p>`), then run:

```bash
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:e2e tests/e2e/admin-primitives.spec.ts
```

Expected: **FAIL** with `expect(200).toBe(404)`. That failure is what makes the assertion in Step 3 worth having; without seeing it, the test is indistinguishable from one asserting a typo'd URL.

- [ ] **Step 3: Guard the route**

```ts
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/**
 * A reference sheet, not a feature. `import.meta.env.DEV` is statically
 * replaced at build time, so the branch is eliminated and the page's markup is
 * tree-shaken out of a production bundle rather than merely being refused at
 * runtime.
 *
 * The admin layout's `locals.staff` guard still applies above this; the 404 is
 * about the page not existing in a shipped console, not about who may see it.
 */
export const load: PageServerLoad = () => {
	if (!import.meta.env.DEV) error(404, 'Not found');

	return {};
};
```

- [ ] **Step 4: Write the sheet**

Create `src/routes/(admin)/admin/_states/+page.svelte`. The structure is a labelled row per primitive group; here are the scaffold and the first two groups in full, and the remaining groups follow the same shape:

```svelte
<script lang="ts">
	import { Inbox } from '@lucide/svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Notice from '$lib/components/ui/Notice.svelte';
	import SegmentedFilter from '$lib/components/ui/SegmentedFilter.svelte';
	import StatCard from '$lib/components/ui/StatCard.svelte';
	import ContentStateBadge from '$lib/components/admin/ContentStateBadge.svelte';
	import GrantStateBadge from '$lib/components/admin/GrantStateBadge.svelte';
	import RequestStateBadge from '$lib/components/admin/RequestStateBadge.svelte';
	import { ACCESS_REQUEST_STATUSES } from '$lib/access-types';
	import { GRANT_DISPLAY_STATES } from '$lib/nda-types';

	// Plain English, not paraglide: this page is dev-only, and twenty
	// untranslated keys in both catalogs would be noise in the files an
	// operator's translator reads.
</script>

{#snippet group(label: string, note: string | null, body: import('svelte').Snippet)}
	<section class="grid gap-3 border-b border-line py-6 md:grid-cols-[7rem_1fr] md:gap-6">
		<p class="text-xs tracking-[0.06em] text-ink-muted uppercase">{label}</p>
		<div class="grid gap-3">
			{@render body()}
			{#if note}<p class="max-w-prose text-base text-ink-muted">{note}</p>{/if}
		</div>
	</section>
{/snippet}

<h1 class="text-2xl text-ink">States sheet</h1>
<p class="mb-4 text-base text-ink-muted">
	Every primitive, every variant, every state — rendered from the real components. Dev only.
</p>

{#snippet buttons()}
	<div class="flex flex-wrap items-center gap-3">
		<Button variant="primary">Primary</Button>
		<Button variant="secondary">Secondary</Button>
		<Button variant="danger">Danger</Button>
		<Button variant="ghost">Ghost</Button>
	</div>
	<div class="flex flex-wrap items-center gap-3">
		<Button variant="primary" disabled>Primary · disabled</Button>
		<Button variant="secondary" disabled>Secondary · disabled</Button>
	</div>
{/snippet}
{@render group(
	'Buttons',
	'Hover and press these — destructive is outlined until pressed, so it can never be hit by muscle memory aimed at a filled button. Only one filled button belongs on a page.',
	buttons
)}

{#snippet status()}
	<div class="flex flex-wrap items-center gap-2">
		{#each GRANT_DISPLAY_STATES as state (state)}
			<GrantStateBadge {state} />
		{/each}
	</div>
	<div class="flex flex-wrap items-center gap-2">
		{#each ACCESS_REQUEST_STATUSES as status (status)}
			<RequestStateBadge {status} decidedByStaffId="staff-1" />
		{/each}
		<!-- The two derived readings: a rule decided it, and it has aged. -->
		<RequestStateBadge status="approved" decidedByStaffId={null} />
		<RequestStateBadge status="pending" decidedByStaffId={null} waitingHours={52} />
	</div>
	<div class="flex flex-wrap items-center gap-2">
		<ContentStateBadge state="draft" />
		<ContentStateBadge state="published" />
		<ContentStateBadge state="untranslated" />
	</div>
{/snippet}
{@render group(
	'Status',
	'Every non-neutral badge carries a glyph, because these screens get printed into audit packs in monochrome and because amber and red converge under deuteranopia. Active and Pending take a dot instead: they are the highest-frequency states, and a dot reads as “a light is on” rather than as an assertion.',
	status
)}
```

Then, in A10's order, the remaining groups:

1. **Fields** — `Input` default, `invalid`, `disabled`, `mono`, each inside a `Field` with a hint; one `Field` with `error="Not a valid domain"` to show the glyph. A10's note: *dates, slugs, hex and priorities are compared, not read.*
2. **Notices** — all three tones; give the `warn` one an `action` of `{ href: '#', label: 'Open' }`.
3. **Empty states** — side by side: an `EmptyState` with `icon={Inbox}`, a title, a message and a secondary `Button`; and a `DataTable` handed three rows plus an unmatched query, so filtered-empty is visible keeping its header. A10's note: *keeping the header says the columns still exist and the list is not broken.*
4. **Filters** — a `SegmentedFilter` with three segments and counts (`active="pending"`, `href="#"` on each); a `ScopeSummary` with a `change` action; a `LocaleTabs` over `['en', 'de', 'fr']` whose `completeness` returns `{ missing: 0, total: 4 }`, `{ missing: 2, total: 4 }` and `{ missing: 4, total: 4 }` respectively — the three annotations A10 draws.
5. **Stat cards** — all four tones in a four-column grid, matching A1's row.
6. **Type scale** — one line per step (`text-xs` … `text-2xl`), each labelled with its size and weight, plus one `font-mono text-sm` line showing a timestamp and an audit action.

- [ ] **Step 5: Look at it**

Run `pnpm dev`, open `/en/admin/_states`, and compare against `docs/design/admin-redesign/A10.png` in light **and** dark. Dark is the mode with no drawn reference, so this is the only look it gets before phase 6's screenshot pass.

- [ ] **Step 6: Run the whole suite**

```bash
pnpm check && pnpm lint
lsof -ti :4173 | xargs kill 2>/dev/null; pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: PASS throughout, including the 404 assertion now that the route exists.

- [ ] **Step 7: Commit**

```bash
npx prettier --write 'src/routes/(admin)/admin/_states' tests/e2e/admin-primitives.spec.ts
git add src/routes tests/e2e
git commit -m "feat(admin): a dev-only states sheet rendering the real primitives"
```

---

## Phase exit criteria

Before phase 2 opens, all of these hold:

- [ ] `pnpm lint`, `pnpm check`, `pnpm test:unit`, `pnpm test:integration`, `pnpm test:e2e` all pass, with `:4173` killed first.
- [ ] `pnpm test:unit --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=1` passes — the new unit files are order-independent.
- [ ] **No screen changed behaviour.** The only new routes are `/admin/_states` (dev-only). No `data-testid` was renamed or removed. No spec file was edited except the amendments Task 2 Step 7 may force.
- [ ] `/en/admin/_states` matches A10 in light and dark.
- [ ] The mockups are in the repo, and the spec's Reference line points at them.

Two things carried into phase 2, deliberately unfinished here: the **one-primary-button assertion** (it fails on the dashboard's window selector until phase 3, spec §11) and **sorting** (no screen draws a sortable header until phase 4, spec §5.2 — `TABLE_FEATURES` gains `rowSortingFeature` there, not now).
