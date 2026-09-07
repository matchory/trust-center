# Admin Visual Design Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the admin area a real design layer — semantic colour tokens, a grouped sidebar, nine UI primitives and a no-JavaScript dark mode — so the console that grants document access stops looking like unstyled HTML.

**Architecture:** A two-level token layer in `src/app.css` (`@theme inline` aliases pointing at `--ui-*` custom properties, redefined per theme) makes every colour swappable. Nine primitives in `src/lib/components/ui/` replace eight class strings that are already copy-pasted hundreds of times across 4,295 lines of admin markup, so each migration is a shrink. Dark mode rides the existing `%lang%` / `transformPageChunk` mechanism and a form-POST cookie, so no client JavaScript is added and the CSP is untouched.

**Tech Stack:** SvelteKit 2 (Svelte 5 runes), Tailwind CSS v4 (`@tailwindcss/vite`, CSS-first config), Vitest (node environment), Playwright.

**Spec:** `docs/superpowers/specs/2026-09-06-admin-visual-design.md`

## Global Constraints

- **Formatting:** tabs, single quotes, no trailing commas, 100-column print width (`.prettierrc`). Run `pnpm format` before every commit.
- **Token namespace is `--ui-*`, never `--tc-*`.** `brandingCss()` owns `--tc-primary`, `--tc-surface`, `--tc-ink` at `:root`, and `src/app.css` loads on portal pages alongside `/branding.css`. Spec §2.1.
- **`@theme inline`, never a bare `@theme`.** A bare block inlines hexes into the generated utilities and dark mode silently repaints nothing. Spec §2.1.
- **Never edit `src/lib/paraglide/`** — it is generated and gitignored.
- **UI strings go in `messages/en.json` *and* `messages/de.json`**, both keyed alphabetically. Both files currently hold 438 keys and must stay equal in length.
- **Build page hrefs with `localizePath()`, never `resolve()`.** `/de/admin/grants` is not a route id. `resolve()` is correct only for the unprefixed `/admin` root link, which the current layout already does.
- **Every `data-testid` in the admin area is a contract.** `admin-audit.spec.ts:37` and `admin-integrations.spec.ts:61` assert nav testids by presence *and* absence. Never rename or drop one.
- **`DataTable` composes row test ids as `{testIdPrefix}-{row.id}` with no `-row-` segment.** Keep it that way.
- **`fail()` in an admin action needs `fail<AdminActionFailure>()`** — the bare form narrows the union and drops `message`.
- **Comments explain *why*, naming the failure mode or the spec section.** Match the surrounding register; do not restate the code.
- **Every task runs `pnpm check` before reporting.** `pnpm build` does not typecheck tests, so a `noUncheckedIndexedAccess` error in a test file survives a green build and a green suite — Task 1's did, and Task 3 hit it. `pnpm check` is the only step that catches it.
- **Commits are GPG-signed.** If signing fails mid-run, stop and ask Moritz to unlock the key. Never pass `--no-gpg-sign`.
- **Verification is running things.** `CLAUDE.md` records two D2 occasions where a conclusion was read off a diff and was wrong. A visual change is the worst candidate for that: look at the screenshots.

## File Structure

**New**

| File | Responsibility |
| --- | --- |
| `src/lib/theme.ts` | Theme names, cookie name and options, four pure functions the endpoint and the hook compose. No SvelteKit imports, so it unit-tests as plain TypeScript. |
| `src/routes/(admin)/admin/theme/+server.ts` | The `POST` that sets the cookie and 303s back. A thin shell over `src/lib/theme.ts`. |
| `src/lib/components/ui/Field.svelte` | Label + hint + error wrapper. Supersedes `admin/FormField.svelte`. |
| `src/lib/components/ui/Input.svelte` | Styled `<input>`; owns `::placeholder` in `ink-faint`. |
| `src/lib/components/ui/Select.svelte` | Styled `<select>`. |
| `src/lib/components/ui/Textarea.svelte` | Styled `<textarea>`. |
| `src/lib/components/ui/Button.svelte` | Four variants, two sizes, `<button>` or `<a>`. |
| `src/lib/components/ui/Panel.svelte` | Bordered surface, optional title/description/actions. |
| `src/lib/components/ui/PageHeader.svelte` | Back link, title, description, actions. |
| `src/lib/components/ui/Badge.svelte` | Status pill, five tones. |
| `src/lib/components/ui/EmptyState.svelte` | "Nothing here yet" with an optional action. |
| `src/lib/components/ui/DescriptionList.svelte` | The `dl` two-column detail pattern. |
| `tests/unit/theme-tokens.test.ts` | Parses `src/app.css` and pins the §2.1 mechanism. |
| `tests/unit/theme.test.ts` | The four pure functions. |
| `tests/unit/admin-sections.test.ts` | Grouping and the active-path matcher. |
| `tests/unit/admin-palette.test.ts` | The closing guard: no raw palette class survives. |
| `tests/e2e/admin-theme.spec.ts` | The toggle end to end, and the portal's immunity to it. |
| `tests/e2e/visual.spec.ts` | Temporary screenshot harness. Deleted in Task 13. |

**Edited**

| File | Change |
| --- | --- |
| `src/app.css` | One line becomes the whole token layer and base rules. |
| `src/app.html` | `%theme%` placeholder on `<html>`. |
| `src/hooks.server.ts` | Extend the existing `transformPageChunk`; read the theme cookie. |
| `src/app.d.ts` | `App.Locals.theme`. |
| `src/lib/admin/sections.ts` | `group` field, `isSectionActive`, `SECTION_GROUPS`. |
| `src/routes/(admin)/admin/+layout.server.ts` | Expose `theme` to the shell. |
| `src/routes/(admin)/admin/+layout.svelte` | The sidebar shell. |
| `src/lib/components/admin/DataTable.svelte` | Rebuilt on the primitives. |
| `messages/en.json`, `messages/de.json` | Nine new keys. |
| 47 pages under `src/routes/(admin)/admin/` | Mechanical primitive substitution, in four batches. |

**Deleted at the end**

`src/lib/components/admin/FormField.svelte` (superseded by `ui/Field.svelte`), `tests/e2e/visual.spec.ts`.

---

## Task 1: Token layer

**Files:**
- Modify: `src/app.css` (currently one line)
- Test: `tests/unit/theme-tokens.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: Tailwind colour utilities `bg-canvas`, `bg-panel`, `bg-panel-muted`, `border-line`, `border-line-strong`, `text-ink`, `text-ink-muted`, `text-ink-faint`, `bg-accent`, `text-accent`, `bg-accent-hover`, `text-accent-ink`, `bg-accent-surface`, `text-ok`, `bg-ok-surface`, `text-warn`, `bg-warn-surface`, `text-danger`, `bg-danger-surface` — each usable with any Tailwind colour prefix (`bg-`, `text-`, `border-`, `ring-`, `outline-`, `divide-`). Every later task uses these and no raw palette class.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/theme-tokens.test.ts`:

```ts
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');

/**
 * The body of the block whose header text appears first, brace-counted rather
 * than matched to the next `}` — the media query wraps a second block, and a
 * non-counting match would truncate at the inner one.
 *
 * Callers pass the trailing ` {`, and must. `@custom-variant` names
 * `[data-theme='dark']` twice before the real selector appears, so a header of
 * just `[data-theme='dark']` matches that line and the search for `{` runs on
 * to `@theme inline {` — returning the alias block, which then passes the
 * dark-selector assertion by being compared against itself.
 */
function block(header: string): string {
	const start = css.indexOf(header);
	if (start === -1) throw new Error(`no block found for ${header}`);

	const open = css.indexOf('{', start);
	let depth = 0;

	for (let i = open; i < css.length; i++) {
		if (css[i] === '{') depth++;
		else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
	}

	throw new Error(`unterminated block for ${header}`);
}

function declarations(body: string): Map<string, string> {
	const found = body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+);/g);
	return new Map([...found].map(([, name, value]) => [name, value.trim()]));
}

const aliases = declarations(block('@theme inline'));
const root = declarations(block(':root {'));
const explicitDark = declarations(block("[data-theme='dark'] {"));
const systemDark = declarations(block(":root:not([data-theme='light']) {"));

describe('the token layer', () => {
	// A bare `@theme` inlines each value into the generated utility, so
	// `bg-canvas` becomes a literal hex and redefining the property under a dark
	// selector repaints nothing. This is the whole mechanism (spec §2.1).
	it('uses @theme inline and never a bare @theme', () => {
		expect(css).toContain('@theme inline');
		expect(css).not.toMatch(/@theme\s+\{/);
	});

	it('declares eighteen colour aliases, each pointing at a --ui- property', () => {
		expect(aliases.size).toBe(18);

		for (const [name, value] of aliases) {
			expect(name).toMatch(/^--color-/);
			expect(value).toMatch(/^var\(--ui-[a-z-]+\)$/);
		}
	});

	// `--tc-*` is the operator's namespace: brandingCss() declares --tc-primary,
	// --tc-surface and --tc-ink at :root, and app.css loads next to
	// /branding.css on every portal page (spec §2.1).
	it('never claims a name in the branding namespace', () => {
		expect(css).not.toMatch(/--tc-/);
	});

	it('gives every alias target a light ramp, a dark ramp and a light default', () => {
		for (const value of aliases.values()) {
			const token = value.slice('var('.length, -1);
			const bare = token.replace('--ui-', '');

			expect(root.has(`--ui-light-${bare}`), `${token} has no light ramp`).toBe(true);
			expect(root.has(`--ui-dark-${bare}`), `${token} has no dark ramp`).toBe(true);
			expect(root.get(token)).toBe(`var(--ui-light-${bare})`);
		}
	});

	// The two dark selectors cannot be one block — CSS has no way to share a
	// declaration list across a bare selector and one inside a media query. What
	// keeps them from drifting is that neither contains a literal: both are
	// nothing but aliases onto the single ramp declared in :root.
	it.each([
		['the explicit dark selector', explicitDark],
		['the prefers-color-scheme selector', systemDark]
	])('%s aliases every token and states no colour of its own', (_label, dark) => {
		const targets = [...aliases.values()].map((value) => value.slice('var('.length, -1));

		expect([...dark.keys()].sort()).toEqual([...targets].sort());

		for (const [name, value] of dark) {
			expect(value).toBe(`var(--ui-dark-${name.replace('--ui-', '')})`);
		}
	});

	it('states every literal colour exactly once, in :root', () => {
		for (const [name, value] of root) {
			const isRamp = name.startsWith('--ui-light-') || name.startsWith('--ui-dark-');
			expect(/#[0-9a-f]{3,8}/i.test(value), `${name} is a literal outside a ramp`).toBe(isRamp);
		}
	});
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `pnpm test:unit tests/unit/theme-tokens.test.ts`
Expected: FAIL — `no block found for @theme inline`, thrown while the module evaluates.

- [ ] **Step 3: Write `src/app.css`**

Replace the entire file:

```css
@import 'tailwindcss';

/* Colour swaps through the indirection below, so a `dark:` utility is needed
   only for the residue — an image's opacity, a border that should vanish
   rather than change hue. */
@custom-variant dark (&:where([data-theme='dark'], [data-theme='dark'] *));

/* `inline`, never a bare `@theme`: a bare block inlines each value into the
   utility it generates, so `bg-canvas` would compile to a literal hex and the
   two dark selectors at the bottom of this file would repaint nothing.
   Spec §2.1.

   Colours only. Tailwind v4 already ships --font-sans, --font-mono,
   --radius-sm and --radius-md at exactly the values this design wants, and a
   token whose value equals the default is a line that can only drift. */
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

/* `--ui-`, not `--tc-`: brandingCss() declares --tc-primary, --tc-surface and
   --tc-ink at :root, and this file loads next to /branding.css on every portal
   page. A shared name would be two declarations of one property, resolved by
   stylesheet order. */
:root {
	/* Both ramps, unconditionally. Every literal colour in this file is here. */
	--ui-light-canvas: #f7f8fa;
	--ui-light-panel: #ffffff;
	--ui-light-panel-muted: #f1f3f6;
	--ui-light-line: #e2e5ea;
	--ui-light-line-strong: #cbd1da;
	--ui-light-ink: #14181f;
	--ui-light-ink-muted: #55606e;
	--ui-light-ink-faint: #8a94a3;
	--ui-light-accent: #2e5aac;
	--ui-light-accent-hover: #274c91;
	--ui-light-accent-ink: #ffffff;
	--ui-light-accent-surface: #e8eef9;
	--ui-light-ok: #067647;
	--ui-light-ok-surface: #e6f4ec;
	--ui-light-warn: #b54708;
	--ui-light-warn-surface: #fdf0e3;
	--ui-light-danger: #b42318;
	--ui-light-danger-surface: #fdecea;

	--ui-dark-canvas: #0e1116;
	--ui-dark-panel: #161a21;
	--ui-dark-panel-muted: #1d222b;
	--ui-dark-line: #262c36;
	--ui-dark-line-strong: #38404d;
	--ui-dark-ink: #e6eaf0;
	--ui-dark-ink-muted: #9aa5b4;
	--ui-dark-ink-faint: #6b7684;
	--ui-dark-accent: #7ca2e8;
	--ui-dark-accent-hover: #9bb8ef;
	--ui-dark-accent-ink: #0e1116;
	--ui-dark-accent-surface: #1b2740;
	--ui-dark-ok: #4ed08c;
	--ui-dark-ok-surface: #12291f;
	--ui-dark-warn: #e5a254;
	--ui-dark-warn-surface: #2b2013;
	--ui-dark-danger: #f27a72;
	--ui-dark-danger-surface: #2e1817;

	/* The active ramp. Light by default; the two selectors below re-alias. */
	--ui-canvas: var(--ui-light-canvas);
	--ui-panel: var(--ui-light-panel);
	--ui-panel-muted: var(--ui-light-panel-muted);
	--ui-line: var(--ui-light-line);
	--ui-line-strong: var(--ui-light-line-strong);
	--ui-ink: var(--ui-light-ink);
	--ui-ink-muted: var(--ui-light-ink-muted);
	--ui-ink-faint: var(--ui-light-ink-faint);
	--ui-accent: var(--ui-light-accent);
	--ui-accent-hover: var(--ui-light-accent-hover);
	--ui-accent-ink: var(--ui-light-accent-ink);
	--ui-accent-surface: var(--ui-light-accent-surface);
	--ui-ok: var(--ui-light-ok);
	--ui-ok-surface: var(--ui-light-ok-surface);
	--ui-warn: var(--ui-light-warn);
	--ui-warn-surface: var(--ui-light-warn-surface);
	--ui-danger: var(--ui-light-danger);
	--ui-danger-surface: var(--ui-light-danger-surface);
}

/* An explicit choice, written by hooks.server.ts from the theme cookie. */
[data-theme='dark'] {
	--ui-canvas: var(--ui-dark-canvas);
	--ui-panel: var(--ui-dark-panel);
	--ui-panel-muted: var(--ui-dark-panel-muted);
	--ui-line: var(--ui-dark-line);
	--ui-line-strong: var(--ui-dark-line-strong);
	--ui-ink: var(--ui-dark-ink);
	--ui-ink-muted: var(--ui-dark-ink-muted);
	--ui-ink-faint: var(--ui-dark-ink-faint);
	--ui-accent: var(--ui-dark-accent);
	--ui-accent-hover: var(--ui-dark-accent-hover);
	--ui-accent-ink: var(--ui-dark-accent-ink);
	--ui-accent-surface: var(--ui-dark-accent-surface);
	--ui-ok: var(--ui-dark-ok);
	--ui-ok-surface: var(--ui-dark-ok-surface);
	--ui-warn: var(--ui-dark-warn);
	--ui-warn-surface: var(--ui-dark-warn-surface);
	--ui-danger: var(--ui-dark-danger);
	--ui-danger-surface: var(--ui-dark-danger-surface);
}

/* "System": no attribute is written, so the OS decides — but an explicit
   `light` must still win, which is what the :not() is for. */
@media (prefers-color-scheme: dark) {
	:root:not([data-theme='light']) {
		--ui-canvas: var(--ui-dark-canvas);
		--ui-panel: var(--ui-dark-panel);
		--ui-panel-muted: var(--ui-dark-panel-muted);
		--ui-line: var(--ui-dark-line);
		--ui-line-strong: var(--ui-dark-line-strong);
		--ui-ink: var(--ui-dark-ink);
		--ui-ink-muted: var(--ui-dark-ink-muted);
		--ui-ink-faint: var(--ui-dark-ink-faint);
		--ui-accent: var(--ui-dark-accent);
		--ui-accent-hover: var(--ui-dark-accent-hover);
		--ui-accent-ink: var(--ui-dark-accent-ink);
		--ui-accent-surface: var(--ui-dark-accent-surface);
		--ui-ok: var(--ui-dark-ok);
		--ui-ok-surface: var(--ui-dark-ok-surface);
		--ui-warn: var(--ui-dark-warn);
		--ui-warn-surface: var(--ui-dark-warn-surface);
		--ui-danger: var(--ui-dark-danger);
		--ui-danger-surface: var(--ui-dark-danger-surface);
	}
}

@layer base {
	body {
		background-color: var(--ui-canvas);
		color: var(--ui-ink);
	}

	/* There is no focus indicator anywhere in the admin area today, which makes
	   keyboard operation of a console that grants document access invisible.
	   One rule here rather than a class every call site must remember. */
	:focus-visible {
		outline: 2px solid var(--ui-accent);
		outline-offset: 2px;
	}

	/* Columns of dates, counts and expiry timestamps shift as their digits
	   change without this. */
	table,
	time,
	.tabular {
		font-variant-numeric: tabular-nums;
	}
}
```

- [ ] **Step 4: Run the test and watch it pass**

Run: `pnpm test:unit tests/unit/theme-tokens.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Prove the build still works with no environment**

Run: `pnpm build`
Expected: exit 0. This is the standing invariant that `vite build` needs neither secrets nor a database; a bad `@theme` block fails here rather than at runtime.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/app.css tests/unit/theme-tokens.test.ts
git commit -m "feat(ui): a semantic token layer, with dark ramps and a test that pins the mechanism"
```

---

## Task 2: Theme module

**Files:**
- Create: `src/lib/theme.ts`
- Test: `tests/unit/theme.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `const THEMES: readonly ['light', 'dark', 'system']`
  - `type Theme = 'light' | 'dark' | 'system'`
  - `const THEME_COOKIE: '__Host-tc_theme'`
  - `const THEME_COOKIE_OPTIONS` — `{ path: '/', httpOnly: true, sameSite: 'lax', secure: true }`
  - `parseTheme(value: unknown): Theme | null`
  - `themeAttribute(value: unknown): string` — `' data-theme="dark"'`, `' data-theme="light"'`, or `''`
  - `isAdminRoute(routeId: string | null): boolean`
  - `safeReturnPath(value: unknown): string`

- [ ] **Step 1: Write the failing test**

Create `tests/unit/theme.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import {
	isAdminRoute,
	parseTheme,
	safeReturnPath,
	THEME_COOKIE,
	THEME_COOKIE_OPTIONS,
	themeAttribute
} from '$lib/theme';

describe('parseTheme', () => {
	it.each(['light', 'dark', 'system'])('accepts %s', (value) => {
		expect(parseTheme(value)).toBe(value);
	});

	it.each([undefined, null, 42, 'Dark', 'sepia', ''])('rejects %o', (value) => {
		expect(parseTheme(value)).toBeNull();
	});
});

describe('themeAttribute', () => {
	it.each([
		['dark', ' data-theme="dark"'],
		['light', ' data-theme="light"']
	])('writes an attribute for the explicit choice %s', (value, expected) => {
		expect(themeAttribute(value)).toBe(expected);
	});

	// "System" writes nothing, so the CSS falls through to
	// prefers-color-scheme. An absent cookie and a stored "system" therefore
	// mean the same thing, and only one of them needs storing.
	it.each(['system', null, undefined, 'nonsense'])('writes nothing for %o', (value) => {
		expect(themeAttribute(value)).toBe('');
	});
});

describe('isAdminRoute', () => {
	// Route ids carry the group, verified against .svelte-kit/types — which is
	// what makes this independent of the locale prefix in the URL.
	it.each(['/(admin)/admin', '/(admin)/admin/grants', '/(admin)/admin/settings/branding'])(
		'recognises %s',
		(routeId) => {
			expect(isAdminRoute(routeId)).toBe(true);
		}
	);

	// A portal response must never carry the attribute: portal pages are
	// cacheable and cookie-free, and HTML varying by cookie lets a shared cache
	// serve one visitor's theme to another (spec §5.1).
	it.each(['/(portal)/documents', '/api/documents/[fileId]', '/branding.css', null])(
		'refuses %o',
		(routeId) => {
			expect(isAdminRoute(routeId)).toBe(false);
		}
	);
});

describe('safeReturnPath', () => {
	it.each(['/admin', '/de/admin/grants', '/admin/settings/integrations?tab=sink'])(
		'passes the same-origin path %s through',
		(value) => {
			expect(safeReturnPath(value)).toBe(value);
		}
	);

	// A second slash or a backslash turns the value into an authority, and the
	// 303 leaves the origin. There is no redirectTo precedent in this codebase
	// to copy, which is why this is spelled out and tested.
	it.each(['//evil.example', '/\\evil.example', 'https://evil.example', 'admin', '', 7, null])(
		'falls back to /admin for %o',
		(value) => {
			expect(safeReturnPath(value)).toBe('/admin');
		}
	);

	// The URL parser strips these three before parsing, so each of these reaches
	// the browser as `//evil.example`. Validating the raw string passes a URL
	// nobody ever resolves.
	it.each(['/\t/evil.example', '/\r/evil.example', '/\n/evil.example', '/\t\t/evil.example'])(
		'falls back to /admin for %j, which the parser would re-form as //evil.example',
		(value) => {
			expect(safeReturnPath(value)).toBe('/admin');
		}
	);

	// The proof, rather than a restatement of the regex: whatever comes back must
	// resolve against the app's origin and stay there.
	it.each([
		'/admin',
		'//evil.example',
		'/\\evil.example',
		'/\t/evil.example',
		'/\r\n//evil.example',
		'https://evil.example'
	])('never returns a value that resolves off-origin, for %j', (value) => {
		expect(new URL(safeReturnPath(value), 'https://trust.example.test').origin).toBe(
			'https://trust.example.test'
		);
	});
});

describe('the cookie', () => {
	// The __Host- prefix mandates Secure, Path=/ and no Domain; a browser
	// silently rejects any Set-Cookie that breaks one, deletions included. Same
	// reasoning, and the same shape, as STAFF_COOKIE_OPTIONS.
	it('is __Host- prefixed and carries options the prefix permits', () => {
		expect(THEME_COOKIE).toBe('__Host-tc_theme');
		expect(THEME_COOKIE_OPTIONS).toEqual({
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: true
		});
	});
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `pnpm test:unit tests/unit/theme.test.ts`
Expected: FAIL — `Failed to resolve import "$lib/theme"`.

- [ ] **Step 3: Write the module**

Create `src/lib/theme.ts`:

```ts
export const THEMES = ['light', 'dark', 'system'] as const;

export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = '__Host-tc_theme';

/**
 * The same shape, and the same reasoning, as STAFF_COOKIE_OPTIONS: the
 * `__Host-` prefix mandates `Secure`, `Path=/` and no `Domain`, and a browser
 * silently rejects any `Set-Cookie` for such a name that breaks one of them —
 * deletions included. Set and delete therefore share this object rather than
 * spelling the attributes out at each call site and drifting.
 */
export const THEME_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	sameSite: 'lax',
	secure: true
} as const;

export function parseTheme(value: unknown): Theme | null {
	return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
		? (value as Theme)
		: null;
}

/**
 * What `hooks.server.ts` substitutes for `%theme%` in `app.html`.
 *
 * "System" deliberately produces nothing: the CSS then falls through to
 * `prefers-color-scheme`, so an absent cookie and a stored "system" are the
 * same state and only one of them has to be represented.
 */
export function themeAttribute(value: unknown): string {
	const theme = parseTheme(value);
	return theme === 'light' || theme === 'dark' ? ` data-theme="${theme}"` : '';
}

/**
 * Route ids carry their group, so `/(admin)/admin/grants` is the id whatever
 * locale prefix the URL had.
 *
 * The attribute is written for admin responses only. Portal responses are
 * cacheable and cookie-free by design; HTML that varied by a cookie would let a
 * shared cache serve one visitor's theme to another, and the `Vary: Cookie`
 * that fixed it would defeat the caching the portal exists to allow (spec §5.1).
 */
export function isAdminRoute(routeId: string | null): boolean {
	return routeId?.startsWith('/(admin)') ?? false;
}

/**
 * A same-origin path, or `/admin`.
 *
 * `//host` and `/\host` are both authorities to a browser, so a 303 to either
 * leaves the origin. One leading slash, and the next character may not be
 * another slash or a backslash.
 *
 * The strip is not cosmetic. The WHATWG URL parser removes ASCII tab, CR and LF
 * from a URL before parsing it, so `/\t/evil.example` is resolved as
 * `//evil.example` — protocol-relative, and off the origin. A tab is a legal
 * header character, so such a value survives intact into `Location`. Validating
 * the raw string would therefore pass a URL the browser never sees; what is
 * checked here is what the parser will actually read.
 */
export function safeReturnPath(value: unknown): string {
	if (typeof value !== 'string') return '/admin';

	const asParsed = value.replace(/[\t\r\n]/g, '');
	return /^\/(?![/\\])/.test(asParsed) ? asParsed : '/admin';
}
```

- [ ] **Step 4: Run the test and watch it pass**

Run: `pnpm test:unit tests/unit/theme.test.ts`
Expected: PASS, 5 describes.

- [ ] **Step 5: Commit**

```bash
pnpm format
git add src/lib/theme.ts tests/unit/theme.test.ts
git commit -m "feat(ui): theme names, cookie options and the four pure functions the toggle needs"
```

---

## Task 3: Dark mode end to end

Wires the module into the request, adds a temporary control to the existing header so the thing is demonstrable, and proves it in a browser. The control moves into the sidebar in Task 5.

**Files:**
- Modify: `src/app.html`
- Modify: `src/hooks.server.ts:194` (the existing `transformPageChunk`) and the cookie read above it
- Modify: `src/app.d.ts`
- Modify: `src/routes/(admin)/admin/+layout.server.ts`
- Modify: `src/routes/(admin)/admin/+layout.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Create: `src/routes/(admin)/admin/theme/+server.ts`
- Test: `tests/e2e/admin-theme.spec.ts`

**Interfaces:**
- Consumes: everything Task 2 produces.
- Produces: `App.Locals.theme: Theme | null`; the admin layout's `data.theme: Theme`; a `POST /admin/theme` endpoint taking form fields `theme` and `returnTo`.

- [ ] **Step 1: Write the failing e2e spec**

Create `tests/e2e/admin-theme.spec.ts`:

```ts
import { expect, test } from '@playwright/test';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('an operator picks a theme and it survives a reload', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');

	// "System" is the default and writes no attribute at all, so the CSS falls
	// through to prefers-color-scheme.
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');

	await page.getByTestId('theme-dark').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	// A cookie, not client state: the point of the form POST is that nothing
	// has to run in the browser for the server to render the right theme.
	await gotoAdmin(page, '/de/admin/grants');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	await page.getByTestId('theme-system').click();
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});

test('the theme returns the operator to the page they set it from', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	await page.getByTestId('theme-light').click();
	await expect(page).toHaveURL(/\/de\/admin\/grants$/);
});

test('a portal page never carries the attribute, even with the cookie set', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');
	await page.getByTestId('theme-dark').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	// Portal responses are cacheable and cookie-free. HTML that varied by a
	// cookie would let a shared cache serve one visitor's theme to another
	// (spec §5.1) — so the attribute is written for admin route ids only.
	await page.goto('/de/documents');
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});
```

- [ ] **Step 2: Run the spec and watch it fail**

Run: `pnpm test:e2e tests/e2e/admin-theme.spec.ts --project=app`
Expected: FAIL — no element with test id `theme-dark`.

Note: this needs `pnpm dev:up` running. Locally the command rebuilds first (`pnpm build && pnpm preview`).

- [ ] **Step 3: Add the placeholder to `src/app.html`**

```html
<html lang="%lang%"%theme%>
```

- [ ] **Step 4: Declare the local in `src/app.d.ts`**

Inside `interface Locals`, after `pathLocale`:

```ts
			/** The operator's explicit choice, or null for "follow the OS". */
			theme: import('$lib/theme').Theme | null;
```

- [ ] **Step 5: Read the cookie and write the attribute in `src/hooks.server.ts`**

Add to the import block:

```ts
import { isAdminRoute, parseTheme, THEME_COOKIE, themeAttribute } from '$lib/theme';
```

Inside `handleRequest`, immediately after the `event.locals.pathLocale = …` / `event.locals.locale = …` assignments:

```ts
	event.locals.theme = parseTheme(event.cookies.get(THEME_COOKIE));
```

Then extend the existing `transformPageChunk` — it is one `.replace` today and becomes two:

```ts
		const response = await resolve(event, {
			transformPageChunk: ({ html }) =>
				html
					.replace('%lang%', event.locals.locale)
					// Admin responses only. A portal page is cacheable and sets no
					// cookie; HTML that varied by one would let a shared cache serve
					// one visitor's theme to another (spec §5.1).
					.replace(
						'%theme%',
						isAdminRoute(event.route.id) ? themeAttribute(event.locals.theme) : ''
					)
		});
```

- [ ] **Step 6: Write the endpoint**

Create `src/routes/(admin)/admin/theme/+server.ts`:

```ts
import { error, redirect } from '@sveltejs/kit';
import { parseTheme, safeReturnPath, THEME_COOKIE, THEME_COOKIE_OPTIONS } from '$lib/theme';
import type { RequestHandler } from './$types';

/**
 * A form POST rather than a fetch, because nothing else in the admin area
 * needs client JavaScript to render correctly and a preference toggled twice a
 * year does not justify being the exception. The cost is one navigation; what
 * it buys is no hydration dependency, no localStorage, and no flash of the
 * wrong theme on the next load.
 *
 * `+server.ts` does not run the `(admin)` layout's server load, so the staff
 * check that guards every admin *page* does not apply here and is made
 * explicitly.
 */
export const POST: RequestHandler = async ({ request, cookies, locals }) => {
	if (!locals.staff) error(403, 'Not signed in.');

	const form = await request.formData();
	const theme = parseTheme(form.get('theme'));

	if (!theme) error(400, 'Unknown theme.');

	// "System" is the absence of a preference, so it is stored as the absence of
	// a cookie. Every attribute must match how it was set or the delete silently
	// does nothing — see THEME_COOKIE_OPTIONS.
	if (theme === 'system') cookies.delete(THEME_COOKIE, THEME_COOKIE_OPTIONS);
	else cookies.set(THEME_COOKIE, theme, { ...THEME_COOKIE_OPTIONS, maxAge: 60 * 60 * 24 * 365 });

	redirect(303, safeReturnPath(form.get('returnTo')));
};
```

- [ ] **Step 7: Expose the current theme to the shell**

In `src/routes/(admin)/admin/+layout.server.ts`, add to the returned object, after `locale`:

```ts
		// "System" is stored as no cookie at all, so null resolves to it here
		// rather than being a third state the control has to render.
		theme: locals.theme ?? 'system',
```

- [ ] **Step 8: Add the nine message keys**

In `messages/en.json`, inserted alphabetically — nine keys, and the same nine in `de.json`:

| Position | Key | Value |
| --- | --- | --- |
| after `admin_answer` | `admin_appearance` | `"Appearance"` |
| after `admin_name` | `admin_nav_group_access` | `"Access control"` |
| | `admin_nav_group_content` | `"Content"` |
| | `admin_nav_group_integrations` | `"Integrations"` |
| | `admin_nav_group_settings` | `"Settings"` |
| after `admin_requirements` | `admin_result_count` | `"{count} of {total}"` |
| after `admin_term_until` | `admin_theme_dark` | `"Dark"` |
| | `admin_theme_light` | `"Light"` |
| | `admin_theme_system` | `"System"` |

In `messages/de.json`, at the same positions:

| Key | Value |
| --- | --- |
| `admin_appearance` | `"Darstellung"` |
| `admin_nav_group_access` | `"Zugriffskontrolle"` |
| `admin_nav_group_content` | `"Inhalte"` |
| `admin_nav_group_integrations` | `"Integrationen"` |
| `admin_nav_group_settings` | `"Einstellungen"` |
| `admin_result_count` | `"{count} von {total}"` |
| `admin_theme_dark` | `"Dunkel"` |
| `admin_theme_light` | `"Hell"` |
| `admin_theme_system` | `"System"` |

`admin_appearance` is *not* "Erscheinungsbild": `admin_branding` already uses that word for the operator's branding page, and two controls named the same thing in one nav is worse than a synonym.

The group keys are added now, with the theme keys, so Task 5 changes no catalogue.

- [ ] **Step 9: Add the temporary control to the existing header**

In `src/routes/(admin)/admin/+layout.svelte`, add to the `<script>`:

```ts
	import { page } from '$app/state';
	import { THEMES } from '$lib/theme';

	const THEME_LABEL: Record<string, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};
```

And inside the header's `<div class="flex items-center gap-4 text-sm">`, before the logout form:

```svelte
			<form method="POST" action="/admin/theme" class="flex items-center gap-1">
				<input type="hidden" name="returnTo" value={page.url.pathname} />
				{#each THEMES as option (option)}
					<button
						name="theme"
						value={option}
						data-testid="theme-{option}"
						aria-pressed={data.theme === option}
						class="rounded px-2 py-0.5 aria-pressed:bg-accent-surface aria-pressed:text-accent"
					>
						{THEME_LABEL[option]?.() ?? option}
					</button>
				{/each}
			</form>
```

- [ ] **Step 10: Run the spec and watch it pass**

Run: `pnpm test:e2e tests/e2e/admin-theme.spec.ts --project=app`
Expected: PASS, 3 tests.

- [ ] **Step 11: Look at it**

Run `pnpm dev`, open `http://localhost:5173/en/admin`, click Dark. The page must actually change colour — not just gain an attribute. If the attribute flips and nothing repaints, `@theme` lost its `inline`.

- [ ] **Step 12: Check and commit**

Run: `pnpm check && pnpm lint`
Expected: both exit 0.

```bash
pnpm format
git add src/app.html src/app.d.ts src/hooks.server.ts src/lib/theme.ts \
	'src/routes/(admin)/admin/theme/+server.ts' \
	'src/routes/(admin)/admin/+layout.server.ts' 'src/routes/(admin)/admin/+layout.svelte' \
	messages/en.json messages/de.json tests/e2e/admin-theme.spec.ts
git commit -m "feat(admin): dark mode through a form POST and a cookie, with no client JavaScript"
```

---

## Task 4: Nav grouping and the active-path matcher

**Files:**
- Modify: `src/lib/admin/sections.ts`
- Test: `tests/unit/admin-sections.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `AdminSection` gains `group: SectionGroup`
  - `type SectionGroup = 'access' | 'content' | 'integrations' | 'settings' | 'audit'`
  - `const SECTION_GROUPS: readonly { key: SectionGroup; label: (() => string) | null }[]` — display order, `label: null` for `audit`
  - `isSectionActive(sectionPath: string, pathname: string): boolean` — `pathname` is locale-stripped

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-sections.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { ADMIN_SECTIONS, isSectionActive, SECTION_GROUPS } from '$lib/admin/sections';

describe('isSectionActive', () => {
	it('activates the section a page belongs to', () => {
		expect(isSectionActive('/admin/requests', '/admin/requests')).toBe(true);
		expect(isSectionActive('/admin/requests', '/admin/requests/9f3a')).toBe(true);
	});

	// The obvious wrong implementation. `startsWith` lights up Requests while
	// the operator is on Requesters, and lights up Access settings on every
	// /admin/settings/* page — so the boundary is a slash, not a prefix.
	it('does not activate a section whose path is a string prefix of another', () => {
		expect(isSectionActive('/admin/requests', '/admin/requesters')).toBe(false);
		expect(isSectionActive('/admin/requests', '/admin/requesters/9f3a')).toBe(false);
	});

	it('keeps the two settings pages apart', () => {
		expect(isSectionActive('/admin/settings/access', '/admin/settings/access')).toBe(true);
		expect(isSectionActive('/admin/settings/access', '/admin/settings/branding')).toBe(false);
		expect(isSectionActive('/admin/settings/branding', '/admin/settings/branding')).toBe(true);
	});

	it('activates nothing on the dashboard', () => {
		for (const section of ADMIN_SECTIONS) {
			expect(isSectionActive(section.path, '/admin'), section.path).toBe(false);
		}
	});

	// The caller strips the locale before asking; a prefixed path is not a thing
	// this function is expected to understand, and quietly matching one would
	// hide a caller that forgot.
	it('does not match a locale-prefixed path', () => {
		expect(isSectionActive('/admin/grants', '/de/admin/grants')).toBe(false);
	});

	it('activates exactly one section for every section path', () => {
		for (const section of ADMIN_SECTIONS) {
			const active = ADMIN_SECTIONS.filter((row) => isSectionActive(row.path, section.path));
			expect(active.map((row) => row.path)).toEqual([section.path]);
		}
	});
});

describe('the groups', () => {
	it('places every section in a declared group', () => {
		const declared = new Set(SECTION_GROUPS.map((group) => group.key));

		for (const section of ADMIN_SECTIONS) {
			expect(declared.has(section.group), `${section.path} is in ${section.group}`).toBe(true);
		}
	});

	it('leaves no group empty', () => {
		for (const group of SECTION_GROUPS) {
			expect(
				ADMIN_SECTIONS.some((section) => section.group === group.key),
				`${group.key} has no sections`
			).toBe(true);
		}
	});

	// A single-entry group with a heading reads as a mistake, and Audit log is
	// its own label already.
	it('gives the audit group no heading', () => {
		expect(SECTION_GROUPS.find((group) => group.key === 'audit')?.label).toBeNull();
	});
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `pnpm test:unit tests/unit/admin-sections.test.ts`
Expected: FAIL — `isSectionActive` and `SECTION_GROUPS` are not exported.

- [ ] **Step 3: Extend `src/lib/admin/sections.ts`**

Add above `AdminSection`:

```ts
export type SectionGroup = 'access' | 'content' | 'integrations' | 'settings' | 'audit';

/**
 * The sidebar's groups, in display order.
 *
 * `label: null` renders no heading: Audit log is the group's only entry and
 * already carries a name, so a heading above it would read as a mistake.
 */
export const SECTION_GROUPS: readonly { key: SectionGroup; label: (() => string) | null }[] = [
	{ key: 'access', label: () => m.admin_nav_group_access() },
	{ key: 'content', label: () => m.admin_nav_group_content() },
	{ key: 'integrations', label: () => m.admin_nav_group_integrations() },
	{ key: 'settings', label: () => m.admin_nav_group_settings() },
	{ key: 'audit', label: null }
];
```

Add `group: SectionGroup;` to the `AdminSection` interface, documented:

```ts
	/** Which sidebar group the section sits under. One word per entry keeps
	 *  adding a section a one-line change. */
	group: SectionGroup;
```

Then add `group` to all nineteen entries, keeping every existing `path`, `label` and `role` untouched:

| Section | `group` |
| --- | --- |
| `/admin/requests`, `/admin/grants`, `/admin/rules`, `/admin/groups`, `/admin/agreements`, `/admin/requesters` | `'access'` |
| `/admin/documents`, `/admin/controls`, `/admin/certifications`, `/admin/subprocessors`, `/admin/faq`, `/admin/updates` | `'content'` |
| `/admin/settings/integrations`, `/admin/tokens`, `/admin/labels`, `/admin/facts` | `'integrations'` |
| `/admin/settings/branding`, `/admin/settings/access` | `'settings'` |
| `/admin/audit` | `'audit'` |

Reorder the array so entries appear grouped, in the group order above — the file's comment already says it is "in the order the admin nav shows them", and the sidebar renders group by group.

Append the matcher:

```ts
/**
 * Whether a section owns the page at `pathname`, which the caller has already
 * stripped of its locale prefix.
 *
 * The boundary is a slash, not a string prefix. `startsWith` would light up
 * Requests while the operator is on Requesters, and light up Access settings on
 * every `/admin/settings/*` page.
 */
export function isSectionActive(sectionPath: string, pathname: string): boolean {
	return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
```

- [ ] **Step 4: Run the test and watch it pass**

Run: `pnpm test:unit tests/unit/admin-sections.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Check and commit**

Run: `pnpm check`
Expected: exit 0 — the layout still compiles, because it iterates `ADMIN_SECTIONS` without reading `group` yet.

```bash
pnpm format
git add src/lib/admin/sections.ts tests/unit/admin-sections.test.ts
git commit -m "feat(admin): group the nav sections and give the shell an active-path matcher"
```

---

## Task 5: The shell

**Files:**
- Modify: `src/routes/(admin)/admin/+layout.svelte` (full rewrite)
- Create: `tests/e2e/visual.spec.ts` (temporary; deleted in Task 13)

**Interfaces:**
- Consumes: `SECTION_GROUPS`, `isSectionActive`, `ADMIN_SECTIONS` (Task 4); `data.theme` (Task 3); `stripLocale` from `$lib/i18n/locale`; `COMPILED_LOCALES` from `$lib/i18n/compiled`.
- Produces: the shell every page renders into. No new props for pages.

- [ ] **Step 1: Write the screenshot harness**

Create `tests/e2e/visual.spec.ts`. This is a tool, not an assertion — it exists so each batch can be looked at, and Task 13 deletes it.

```ts
import { expect, test } from '@playwright/test';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

const PAGES = [
	['dashboard', '/de/admin'],
	['grants', '/de/admin/grants'],
	['requests', '/de/admin/requests'],
	['branding', '/de/admin/settings/branding'],
	['audit', '/de/admin/audit'],
	['tokens', '/de/admin/tokens']
] as const;

// Not part of the suite's contract: no assertion here can tell a good layout
// from a bad one. It writes the six pages in both themes so a human can look,
// which is the only verification a visual change actually has.
test('capture the admin area in both themes', async ({ page }) => {
	test.slow();
	await signInAsAdmin(page);
	await page.setViewportSize({ width: 1440, height: 900 });

	for (const theme of ['light', 'dark'] as const) {
		await gotoAdmin(page, '/de/admin');
		await page.getByTestId(`theme-${theme}`).click();
		await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

		for (const [name, path] of PAGES) {
			await gotoAdmin(page, path);
			await page.screenshot({ path: `screenshots/${name}-${theme}.png`, fullPage: true });
		}
	}
});
```

Add `screenshots/` to `.gitignore`.

- [ ] **Step 2: Rewrite `src/routes/(admin)/admin/+layout.svelte`**

```svelte
<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { ADMIN_SECTIONS, isSectionActive, SECTION_GROUPS } from '$lib/admin/sections';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { localizePath, stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { THEMES } from '$lib/theme';
	import type { LayoutServerData } from './$types';

	let { data, children }: { data: LayoutServerData; children: import('svelte').Snippet } = $props();

	const THEME_LABEL: Record<string, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

	// `isSectionActive` takes a locale-free path; COMPILED_LOCALES rather than
	// the enabled subset, because the prefix is structural.
	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);

	// The nav shows only what the route would allow, so no link ever 403s. A
	// group whose every entry is filtered out renders nothing at all — an empty
	// "Integrations" heading would disclose the shape of what an approver is
	// refused.
	let groups = $derived(
		SECTION_GROUPS.map((group) => ({
			...group,
			sections: ADMIN_SECTIONS.filter(
				(section) =>
					section.group === group.key && (!section.role || section.role === data.staff.role)
			)
		})).filter((group) => group.sections.length > 0)
	);
</script>

<svelte:head>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[15rem_1fr]">
	<!-- Below `lg` this is the same markup reflowed by CSS into a scrolling
	     strip above the content, rather than a disclosure. A <details> cannot be
	     forced open by CSS at wide viewports, so honouring one would mean a
	     second copy of the nav; a JavaScript drawer would either render
	     collapsed on the server, leaving a no-JS operator with no navigation, or
	     render open and visibly collapse on hydration. -->
	<div
		class="flex flex-col gap-6 border-b border-line bg-panel px-4 py-4
			lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-r lg:border-b-0"
	>
		<a href={resolve('/admin')} class="flex items-center gap-2 px-2">
			{#if data.branding.logoStorageKey}
				<img src="/api/branding/logo" alt={data.branding.organizationName} class="h-6 w-auto" />
			{/if}
			<span class="truncate text-sm font-semibold">{data.branding.organizationName}</span>
		</a>

		<nav
			aria-label={m.nav_admin()}
			class="flex gap-6 overflow-x-auto lg:flex-1 lg:flex-col lg:gap-5 lg:overflow-x-visible"
		>
			{#each groups as group (group.key)}
				<div class="flex shrink-0 flex-col gap-1">
					{#if group.label}
						<h2 class="px-2 text-[11px] font-medium tracking-[0.06em] text-ink-muted uppercase">
							{group.label()}
						</h2>
					{/if}

					<ul class="flex gap-1 lg:flex-col">
						{#each group.sections as section (section.path)}
							{@const active = isSectionActive(section.path, current)}
							<li class="flex items-center gap-1">
								<a
									href={localizePath(section.path, data.locale)}
									data-testid="admin-nav-{section.path.split('/').pop()}"
									aria-current={active ? 'page' : undefined}
									class="rounded-sm px-2 py-1 text-sm whitespace-nowrap
										{active ? 'bg-accent-surface font-medium text-accent' : 'text-ink hover:bg-panel-muted'}"
								>
									{section.label()}
								</a>

								<!-- The audit sink's failure mode is that the compliance
								     record quietly stops leaving the box, and on a deployment
								     with no metrics collector nothing else would say so
								     (spec §9, §10). -->
								{#if section.path === '/admin/settings/integrations' && data.auditSinkBacklog}
									<span
										data-testid="admin-nav-auditsink-backlog"
										title={m.admin_auditsink_backlog()}
										class="rounded-sm bg-warn-surface px-1.5 py-0.5 text-xs text-warn"
									>
										!
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</nav>

		<div class="flex flex-col gap-3 border-t border-line pt-4 text-sm">
			<div class="flex flex-wrap items-center gap-2 px-2">
				<span data-testid="staff-email" class="truncate text-ink-muted">{data.staff.email}</span>
				<span
					data-testid="staff-role"
					class="rounded-sm bg-panel-muted px-1.5 py-0.5 text-xs text-ink-muted"
				>
					{data.staff.role}
				</span>
			</div>

			<form method="POST" action="/admin/theme" class="flex items-center gap-1 px-2">
				<input type="hidden" name="returnTo" value={page.url.pathname} />
				<span class="sr-only">{m.admin_appearance()}</span>
				{#each THEMES as option (option)}
					<button
						name="theme"
						value={option}
						data-testid="theme-{option}"
						aria-pressed={data.theme === option}
						class="rounded-sm px-2 py-0.5 text-xs text-ink-muted hover:bg-panel-muted
							aria-pressed:bg-accent-surface aria-pressed:text-accent"
					>
						{THEME_LABEL[option]?.() ?? option}
					</button>
				{/each}
			</form>

			<form method="POST" action="/auth/logout" class="px-2">
				<button
					data-testid="sign-out"
					type="submit"
					class="text-sm text-ink-muted underline underline-offset-4 hover:text-ink"
				>
					{m.admin_sign_out()}
				</button>
			</form>
		</div>
	</div>

	<main class="mx-auto w-full max-w-[1200px] px-8 py-8">
		{@render children()}
	</main>
</div>
```

- [ ] **Step 3: Add branding to the admin layout load**

`data.branding` does not exist on the admin layout yet. In `src/routes/(admin)/admin/+layout.server.ts`, add the import and the field:

```ts
import { getBranding } from '$lib/server/content/branding';
```

```ts
		// Logo and name only. `/branding.css` is deliberately not loaded here:
		// --tc-primary is any six-digit hex an operator can set, including values
		// that fail contrast as a 2px focus ring or as button text. The portal is
		// where an operator's brand belongs (spec §2.4).
		branding: await getBranding(getDb()),
```

- [ ] **Step 4: Run the nav's contract**

Run: `pnpm test:e2e tests/e2e/admin-audit.spec.ts tests/e2e/admin-integrations.spec.ts tests/e2e/admin-theme.spec.ts --project=app`
Expected: PASS. These three are the shell's contract — nav testids by role, the backlog badge's absence, and the theme control.

- [ ] **Step 5: Look at it**

Run: `pnpm test:e2e tests/e2e/visual.spec.ts --project=app`

Then read the twelve files in `screenshots/`. At this point the shell is styled and the pages inside it are not — expect glaring white panels against the new canvas. That contrast is the point: it is what the remaining tasks remove.

- [ ] **Step 6: Check, lint and commit**

Run: `pnpm check && pnpm lint`
Expected: both exit 0.

```bash
pnpm format
git add 'src/routes/(admin)/admin/+layout.svelte' 'src/routes/(admin)/admin/+layout.server.ts' \
	tests/e2e/visual.spec.ts .gitignore
git commit -m "feat(admin): a grouped sidebar with an active state, replacing the nineteen-item strip"
```

---

## Task 6: Form primitives, proved on `subprocessors/new`

**Files:**
- Create: `src/lib/components/ui/Field.svelte`, `Input.svelte`, `Select.svelte`, `Textarea.svelte`
- Modify: `src/routes/(admin)/admin/subprocessors/new/+page.svelte`

**Interfaces:**
- Consumes: the tokens from Task 1.
- Produces:
  - `Field` — props `label: string`, `hint?: string`, `error?: string | null`, `children: Snippet`. Renders a `<label>` wrapper, so the control inside is associated without an `id`.
  - `Input`, `Select`, `Textarea` — every native attribute forwarded via `...rest`; `Select` and `Textarea` take `children`. All three accept `invalid?: boolean`.

- [ ] **Step 1: Write `Input.svelte`**

```svelte
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	// `class` is pulled out of the rest props on purpose. A literal `class=`
	// attribute written after `{...rest}` wins over a caller's, so spreading and
	// then setting the attribute would silently discard every `class` a call
	// site passes — a styling bug with no error and no type failure.
	let {
		invalid = false,
		class: className = '',
		...rest
	}: HTMLInputAttributes & { invalid?: boolean } = $props();
</script>

<!-- `ink-faint` fails 4.5:1 and therefore lives here, on the placeholder and
     the disabled state, rather than anywhere a page could reach it. -->
<input
	{...rest}
	aria-invalid={invalid || undefined}
	class="rounded-sm border bg-panel px-2 py-1 text-sm text-ink
		placeholder:text-ink-faint
		disabled:bg-panel-muted disabled:text-ink-faint
		{invalid ? 'border-danger' : 'border-line-strong'} {className}"
/>
```

`Select` and `Textarea` below take the `class` prop the same way, and for the same reason.

- [ ] **Step 2: Write `Select.svelte` and `Textarea.svelte`**

`Select.svelte`:

```svelte
<script lang="ts">
	import type { HTMLSelectAttributes } from 'svelte/elements';

	let {
		invalid = false,
		class: className = '',
		children,
		...rest
	}: HTMLSelectAttributes & { invalid?: boolean; children: import('svelte').Snippet } = $props();
</script>

<select
	{...rest}
	aria-invalid={invalid || undefined}
	class="rounded-sm border bg-panel px-2 py-1 text-sm text-ink
		disabled:bg-panel-muted disabled:text-ink-faint
		{invalid ? 'border-danger' : 'border-line-strong'} {className}"
>
	{@render children()}
</select>
```

`Textarea.svelte`:

```svelte
<script lang="ts">
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	let {
		invalid = false,
		class: className = '',
		...rest
	}: HTMLTextareaAttributes & { invalid?: boolean } = $props();
</script>

<textarea
	{...rest}
	aria-invalid={invalid || undefined}
	class="rounded-sm border bg-panel px-2 py-1 text-sm text-ink
		placeholder:text-ink-faint
		disabled:bg-panel-muted disabled:text-ink-faint
		{invalid ? 'border-danger' : 'border-line-strong'} {className}"
></textarea>
```

- [ ] **Step 3: Write `Field.svelte`**

Supersedes `admin/FormField.svelte`, which stays in place until Task 13 deletes it — 27 files import it and they move in batches.

```svelte
<script lang="ts">
	let {
		label,
		hint = null,
		error = null,
		children
	}: {
		label: string;
		hint?: string | null;
		error?: string | null;
		children: import('svelte').Snippet;
	} = $props();
</script>

<!-- A wrapping <label> rather than a `for`/`id` pair: the control is always the
     only one inside, and an id would have to be unique across a page that
     repeats fields per locale. -->
<label class="grid gap-1">
	<span class="text-sm font-medium text-ink">{label}</span>
	{@render children()}
	{#if hint}<span class="text-xs text-ink-muted">{hint}</span>{/if}
	{#if error}<span class="text-sm text-danger">{error}</span>{/if}
</label>
```

- [ ] **Step 4: Migrate `subprocessors/new/+page.svelte` onto them**

Replace the whole file:

```svelte
<script lang="ts">
	import { enhance } from '$app/forms';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<h1 class="mb-6 text-xl font-semibold">{m.admin_new()}</h1>

<form method="POST" use:enhance class="grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4">
	<Field label={m.admin_slug()}>
		<Input data-testid="subprocessor-slug" name="slug" required invalid={form?.field === 'slug'} />
	</Field>

	<Field label={m.admin_name()}>
		<Input data-testid="subprocessor-name" name="name" required />
	</Field>

	<Field label={m.admin_legal_entity()}>
		<Input data-testid="subprocessor-legal-entity" name="legalEntity" required />
	</Field>

	<Field label={m.subprocessors_country()}>
		<Input data-testid="subprocessor-country" name="country" required maxlength={2} placeholder="DE" />
	</Field>

	<Field label={m.subprocessors_region()}>
		<Input data-testid="subprocessor-region" name="region" required placeholder="EU" />
	</Field>

	{#if form?.field === 'slug'}
		<p data-testid="error-slug" class="text-sm text-danger">{m.admin_error_slug()}</p>
	{/if}

	<button
		data-testid="subprocessor-create"
		class="justify-self-start rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink hover:bg-accent-hover"
	>
		{m.admin_new()}
	</button>
</form>
```

The button stays a raw `<button>` for one task only — Task 7 introduces `Button` and this page is not revisited, so change it there.

- [ ] **Step 5: Verify**

Run: `pnpm check && pnpm test:e2e tests/e2e/admin-content.spec.ts --project=app`
Expected: both PASS. `admin-content.spec.ts` drives `/admin/subprocessors/new` and asserts on `subprocessor-*` test ids, all of which survive.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/components/ui 'src/routes/(admin)/admin/subprocessors/new/+page.svelte'
git commit -m "feat(ui): form primitives, and the first page off the 110 copies of the input string"
```

---

## Task 7: Display primitives, proved on `grants`

**Files:**
- Create: `src/lib/components/ui/Button.svelte`, `Panel.svelte`, `PageHeader.svelte`, `Badge.svelte`, `EmptyState.svelte`, `DescriptionList.svelte`
- Modify: `src/routes/(admin)/admin/grants/+page.svelte`, `src/routes/(admin)/admin/subprocessors/new/+page.svelte` (its one raw button)

**Interfaces:**
- Consumes: the tokens from Task 1.
- Produces:
  - `Button` — `variant?: 'primary' | 'secondary' | 'danger' | 'ghost'` (default `secondary`), `size?: 'sm' | 'md'` (default `md`), `href?: string`; renders `<a>` when `href` is set, `<button>` otherwise; all native attributes forwarded.
  - `Panel` — `title?: string`, `description?: string`, `actions?: Snippet`, `children: Snippet`.
  - `PageHeader` — `title: string`, `description?: string`, `back?: { href: string; label: string }`, `actions?: Snippet`.
  - `Badge` — `tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info'` (default `neutral`), `children: Snippet`.
  - `EmptyState` — `message: string`, `children?: Snippet` for an action.
  - `DescriptionList` — `children: Snippet`; used with `<dt>`/`<dd>` pairs supplied by the caller.

- [ ] **Step 1: Write `Button.svelte`**

```svelte
<script lang="ts">
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

	// The anchor attributes are narrowed to those the button type does not
	// already claim. A plain intersection makes `type` the intersection of
	// `"submit" | "reset" | "button"` and `string`, which svelte-check reports
	// at every call site rather than here.
	type Props = {
		variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
		size?: 'sm' | 'md';
		href?: string;
		children: import('svelte').Snippet;
	} & HTMLButtonAttributes &
		Omit<HTMLAnchorAttributes, keyof HTMLButtonAttributes>;

	let {
		variant = 'secondary',
		size = 'md',
		href,
		class: className = '',
		children,
		...rest
	}: Props = $props();

	const VARIANT = {
		primary: 'bg-accent text-accent-ink hover:bg-accent-hover',
		secondary: 'border border-line-strong bg-panel text-ink hover:bg-panel-muted',
		danger: 'border border-danger bg-panel text-danger hover:bg-danger-surface',
		ghost: 'text-ink-muted hover:bg-panel-muted hover:text-ink'
	};

	const SIZE = { sm: 'px-2 py-1 text-xs', md: 'px-3 py-1.5 text-sm' };

	// `className` is appended rather than left in `rest`: a literal `class=`
	// after `{...rest}` would discard whatever the call site passed.
	let classes = $derived(
		`inline-flex items-center gap-1.5 rounded-md font-medium disabled:opacity-50 ${VARIANT[variant]} ${SIZE[size]} ${className}`
	);
</script>

{#if href}
	<a {href} {...rest} class={classes}>{@render children()}</a>
{:else}
	<button {...rest} class={classes}>{@render children()}</button>
{/if}
```

- [ ] **Step 2: Write `Panel.svelte`, `PageHeader.svelte`, `Badge.svelte`, `EmptyState.svelte`, `DescriptionList.svelte`**

`Panel.svelte`:

```svelte
<script lang="ts">
	let {
		title = null,
		description = null,
		actions = null,
		children
	}: {
		title?: string | null;
		description?: string | null;
		actions?: import('svelte').Snippet | null;
		children: import('svelte').Snippet;
	} = $props();
</script>

<section class="rounded-md border border-line bg-panel">
	{#if title || actions}
		<header class="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3">
			<div class="grid gap-0.5">
				{#if title}<h2 class="text-[15px] font-semibold text-ink">{title}</h2>{/if}
				{#if description}<p class="text-sm text-ink-muted">{description}</p>{/if}
			</div>
			{#if actions}<div class="ml-auto flex items-center gap-2">{@render actions()}</div>{/if}
		</header>
	{/if}

	<div class="p-4">{@render children()}</div>
</section>
```

`PageHeader.svelte`:

```svelte
<script lang="ts">
	let {
		title,
		description = null,
		back = null,
		actions = null
	}: {
		title: string;
		description?: string | null;
		back?: { href: string; label: string } | null;
		actions?: import('svelte').Snippet | null;
	} = $props();
</script>

<header class="mb-6 flex flex-wrap items-start gap-3">
	<div class="grid gap-1">
		{#if back}
			<a href={back.href} class="text-sm text-accent underline underline-offset-4">{back.label}</a>
		{/if}
		<h1 class="text-xl font-semibold text-ink">{title}</h1>
		{#if description}<p class="max-w-prose text-sm text-ink-muted">{description}</p>{/if}
	</div>

	{#if actions}<div class="ml-auto flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
</header>
```

`Badge.svelte`:

```svelte
<script lang="ts">
	let {
		tone = 'neutral',
		children
	}: {
		tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
		children: import('svelte').Snippet;
	} = $props();

	const TONE = {
		neutral: 'bg-panel-muted text-ink-muted',
		ok: 'bg-ok-surface text-ok',
		warn: 'bg-warn-surface text-warn',
		danger: 'bg-danger-surface text-danger',
		info: 'bg-accent-surface text-accent'
	};
</script>

<span class="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium {TONE[tone]}">
	{@render children()}
</span>
```

`EmptyState.svelte`:

```svelte
<script lang="ts">
	let {
		message,
		children = null
	}: { message: string; children?: import('svelte').Snippet | null } = $props();
</script>

<div class="grid justify-items-center gap-3 px-4 py-10 text-center">
	<p class="text-sm text-ink-muted">{message}</p>
	{#if children}{@render children()}{/if}
</div>
```

`DescriptionList.svelte`:

```svelte
<script lang="ts">
	let { children }: { children: import('svelte').Snippet } = $props();
</script>

<!-- The `dt` styling is here rather than at each call site: nine detail pages
     repeat the same two-column pattern, and the micro-label treatment is what
     makes a dense `dl` scannable. -->
<dl
	class="grid max-w-2xl grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm
		[&>dt]:text-[11px] [&>dt]:font-medium [&>dt]:tracking-[0.06em] [&>dt]:text-ink-muted [&>dt]:uppercase
		[&>dt]:self-center [&>dd]:text-ink"
>
	{@render children()}
</dl>
```

- [ ] **Step 3: Fix the one raw button left in Task 6**

In `src/routes/(admin)/admin/subprocessors/new/+page.svelte`, add `import Button from '$lib/components/ui/Button.svelte';` and replace the trailing `<button …>` with:

```svelte
	<Button variant="primary" data-testid="subprocessor-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
```

- [ ] **Step 4: Migrate `grants/+page.svelte`**

Change the header block from:

```svelte
<div class="mb-6">
	<h1 class="text-2xl font-semibold">{m.nav_grants()}</h1>
	<p class="mt-1 text-sm text-neutral-600">{m.admin_grants_intro()}</p>
</div>
```

to:

```svelte
<PageHeader title={m.nav_grants()} description={m.admin_grants_intro()} />
```

In the `cell` snippet, change these three, leaving every `data-testid` untouched:

```svelte
			<span class="ml-2 text-xs text-ink-muted">{row.name}</span>
```

```svelte
					<span data-testid="grant-blocked-{row.id}" class="text-xs text-danger">
```

```svelte
					<form method="POST" action="?/revoke" use:enhance>
						<input type="hidden" name="grantId" value={row.id} />
						<Button variant="secondary" size="sm" data-testid="grant-revoke-{row.id}">
							{m.admin_revoke()}
						</Button>
					</form>
```

Add the two imports.

- [ ] **Step 5: Verify**

Run: `pnpm check && pnpm test:e2e tests/e2e/admin-requests.spec.ts tests/e2e/admin-access.spec.ts --project=app`
Expected: both PASS. Both specs drive `/admin/grants`.

Run: `grep -rn 'bg-white\|text-neutral-\|border-neutral-\|bg-neutral-\|text-red-\|text-ink-faint' 'src/routes/(admin)/admin/grants' 'src/routes/(admin)/admin/subprocessors/new'`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
pnpm format
git add src/lib/components/ui 'src/routes/(admin)/admin/grants/+page.svelte' \
	'src/routes/(admin)/admin/subprocessors/new/+page.svelte'
git commit -m "feat(ui): display primitives, proved on the grants list"
```

---

## Task 8: Rebuild `DataTable`

**Files:**
- Modify: `src/lib/components/admin/DataTable.svelte`
- Modify: `src/routes/(admin)/admin/labels/+page.svelte`

**Interfaces:**
- Consumes: `Input`, `EmptyState` (Tasks 6–7); `m.admin_result_count` (Task 3).
- Produces: `DataTable` with **the same props it has today** — `rows`, `columns`, `searchText`, `cell`, `testIdPrefix`. No call site changes. Row test ids stay `{testIdPrefix}-{row.id}`, with no `-row-` segment.

- [ ] **Step 1: Rewrite the component**

```svelte
<script lang="ts" generics="Row extends { id: string }">
	import Input from '$lib/components/ui/Input.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import { m } from '$lib/paraglide/messages.js';

	interface Column {
		key: string;
		header: string;
	}

	let {
		rows,
		columns,
		searchText,
		cell,
		testIdPrefix = 'row'
	}: {
		rows: readonly Row[];
		columns: readonly Column[];
		/** The searchable text for a row. Filtering is client-side: a trust
		 * center has tens of entries, and the whole list is already in the
		 * payload. */
		searchText: (row: Row) => string;
		cell: import('svelte').Snippet<[Row, string]>;
		testIdPrefix?: string;
	} = $props();

	let query = $state('');

	let visible = $derived(
		rows.filter((row) => searchText(row).toLowerCase().includes(query.trim().toLowerCase()))
	);
</script>

<div class="flex items-center gap-3 pb-3">
	<Input
		data-testid="{testIdPrefix}-search"
		bind:value={query}
		placeholder={m.admin_search()}
		class="w-64"
	/>
	<span class="text-xs text-ink-muted tabular">
		{m.admin_result_count({ count: visible.length, total: rows.length })}
	</span>
</div>

<!-- The radius lives on this wrapper, not on the table: `rounded` on a <table>
     does not clip its children, which is why every list view had square corners
     and a header background overrunning the curve. -->
<div class="overflow-hidden rounded-md border border-line bg-panel">
	<table class="w-full text-left text-[13px]">
		<thead class="bg-panel-muted">
			<tr>
				{#each columns as column (column.key)}
					<th
						class="px-3 py-2.5 text-[11px] font-medium tracking-[0.06em] text-ink-muted uppercase"
					>
						{column.header}
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each visible as row (row.id)}
				<tr
					data-testid="{testIdPrefix}-{row.id}"
					class="border-t border-line hover:bg-panel-muted/60"
				>
					{#each columns as column (column.key)}
						<td class="px-3 py-2.5 align-middle text-ink">{@render cell(row, column.key)}</td>
					{/each}
				</tr>
			{:else}
				<tr class="border-t border-line">
					<td colspan={columns.length}>
						<EmptyState message={m.admin_no_entries()} />
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>
```

- [ ] **Step 2: Migrate `labels/+page.svelte`**

Fifteen call sites use `DataTable`; this is the one that also has its own empty state, its own create form and a mono column, so it exercises every primitive at once.

Replace the header, form and empty-state blocks:

```svelte
<PageHeader title={m.nav_labels()} description={m.admin_labels_intro()} />

<form method="POST" action="?/create" use:enhance class="mb-8 grid max-w-lg gap-3">
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_label_key()} hint={m.admin_label_key_hint()}>
				<Input
					data-testid="label-key"
					name="key"
					required
					class="font-mono"
					invalid={form?.field === 'key'}
				/>
			</Field>

			<Field label={m.admin_label_description()}>
				<Input data-testid="label-description" name="description" />
			</Field>

			{#if form?.field === 'key'}
				<p data-testid="error-key" class="text-sm text-danger">{m.admin_label_key_hint()}</p>
			{/if}

			<Button variant="primary" data-testid="label-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>

{#if form?.message === 'in_use'}
	<p data-testid="label-in-use" class="mb-2 text-sm text-danger">{m.admin_label_in_use()}</p>
{/if}

{#if data.labels.length === 0}
	<div data-testid="labels-empty" class="rounded-md border border-line bg-panel">
		<EmptyState message={m.admin_labels_empty()} />
	</div>
{:else}
```

Leave the `rows` derivation and its comment exactly as they are — `id` carries the label key for the `label-row-<key>` test-id contract, and `recordId` carries the uuid the delete action needs. Both halves move together, and neither is being changed here.

Migrate the remainder of the `cell` snippet's colour classes with the substitution table in Task 9.

- [ ] **Step 3: Verify**

Run: `pnpm check && pnpm test:e2e tests/e2e/facts.spec.ts --project=app`
Expected: PASS. `facts.spec.ts` drives `/admin/labels` and addresses rows as `label-row-<key>`.

- [ ] **Step 4: Look at a table**

Run: `pnpm test:e2e tests/e2e/visual.spec.ts --project=app` and read `screenshots/grants-light.png` and `screenshots/grants-dark.png`. Corners clipped, header legible, rows on a 40px rhythm, numbers aligned.

- [ ] **Step 5: Commit**

```bash
pnpm format
git add src/lib/components/admin/DataTable.svelte 'src/routes/(admin)/admin/labels/+page.svelte'
git commit -m "feat(admin): rebuild DataTable on the primitives, and clip the radius it never clipped"
```

---

## Tasks 9–12: Page migration

Four batches, one per nav group. Each is mechanical: no logic, no test ids, no props change. Every batch follows the same five steps, so the substitution table is stated once here and referenced by each.

### The substitution table

| Before | After |
| --- | --- |
| `<input … class="rounded border px-2 py-1" />` | `<Input … />` |
| `<input … class="rounded border px-2 py-1 font-mono" />` | `<Input … class="font-mono" />` |
| `<select … class="rounded border px-2 py-1">` | `<Select …>` |
| `<textarea … class="rounded border px-2 py-1">` | `<Textarea … />` |
| `<button class="justify-self-start rounded bg-neutral-900 px-3 py-1.5 text-white">` | `<Button variant="primary" class="justify-self-start">` |
| `<button class="ml-auto rounded bg-neutral-900 px-3 py-1.5 text-sm text-white">` | `<Button variant="primary" class="ml-auto">` |
| `<button class="rounded border border-red-300 px-3 py-1.5 text-sm text-red-700">` | `<Button variant="danger">` |
| `<button class="rounded border px-2 py-1">` | `<Button size="sm">` |
| `<h1 class="text-2xl font-semibold">X</h1>` + following `<p>` | `<PageHeader title={X} description={…} />` |
| `<h1 class="mb-6 text-2xl font-semibold">X</h1>` | `<PageHeader title={X} />` |
| `class="… rounded border bg-white p-4"` | `<Panel>` (move layout classes to a wrapper) |
| `<dl class="… grid-cols-[auto_1fr] …">` | `<DescriptionList>` |
| `import FormField from '$lib/components/admin/FormField.svelte'` | `import Field from '$lib/components/ui/Field.svelte'` (and `<FormField>` → `<Field>`) |
| `bg-white` | `bg-panel` |
| `bg-neutral-50` | `bg-panel-muted` |
| `bg-neutral-100` | `bg-panel-muted` |
| `border` with no colour | `border border-line` |
| `text-neutral-500`, `text-neutral-600` | `text-ink-muted` |
| `text-neutral-400` | `text-ink-muted` |
| `text-red-700` | `text-danger` |
| `border-red-300` | `border-danger` |
| `bg-amber-100`, `text-amber-900` | `bg-warn-surface`, `text-warn` |
| `text-2xl` on a heading below `h1` | `text-[15px] font-semibold` |

**Both** `text-neutral-500` and `text-neutral-600` become `text-ink-muted`. `text-ink-faint` fails 4.5:1 and exists only inside the primitives, on `::placeholder` and `:disabled`; the guard test in Task 13 fails if it appears under `src/routes/(admin)`.

A status word rendered as bare text — request status, grant state, token state, integration status, agreement status — becomes a `<Badge>`, with the tone its meaning implies: `ok` for approved/active/enabled/published, `danger` for denied/revoked/failed, `warn` for pending/expiring/disabled, `neutral` for everything else. Keep the `data-testid` on the `Badge`.

### Batch steps

Every batch runs these five, substituting its own file list and specs:

- [ ] **Step 1:** Apply the substitution table to each file in the batch, in order. Change nothing else — not a `data-testid`, not a form action, not a comment.
- [ ] **Step 2:** Run `pnpm check`. Expected: exit 0.
- [ ] **Step 3:** Run the batch's e2e specs. Expected: PASS.
- [ ] **Step 4:** Run the batch's grep. Expected: no output.

```bash
grep -rnE 'bg-white|bg-black|(bg|text|border|divide|ring)-(neutral|gray|slate|zinc|stone|red|amber|green|blue|emerald|yellow)-[0-9]{2,3}|(^|[^:[:alnum:]_-])text-ink-faint' <the batch's directories>
```

**This must match Task 13's guard regex exactly, and an earlier draft did not.** The first version listed only `neutral`, `red` and `amber`, so `text-green-700` (nine occurrences, used for every "Saved" confirmation and for the audit sink's healthy states) and `bg-emerald-50` passed every per-batch check and would have surfaced only at Task 13, as a pile of failures in four batches nobody was still looking at. A per-batch check narrower than the final gate is worse than no per-batch check, because it reads as reassurance.

Their token mappings: `text-green-700` → `text-ok`; `bg-emerald-50` → `bg-ok-surface`; `text-emerald-800` → `text-ok`.

- [ ] **Step 5:** Run `pnpm test:e2e tests/e2e/visual.spec.ts --project=app`, read the dark screenshots, and confirm nothing in the batch glares white. Then `pnpm format` and commit.

---

### Task 9: Batch A — Access control (14 files)

**Files:** `requests/+page.svelte`, `requests/[id]/+page.svelte`, `grants/+page.svelte` *(already done in Task 7 — verify only)*, `rules/+page.svelte`, `rules/[id]/+page.svelte`, `rules/new/+page.svelte`, `groups/+page.svelte`, `groups/[id]/+page.svelte`, `agreements/+page.svelte`, `agreements/new/+page.svelte`, `agreements/[id]/+page.svelte`, `agreements/[id]/versions/[versionId]/+page.svelte`, `requesters/+page.svelte`, `requesters/[id]/+page.svelte`

Also `src/lib/components/admin/ScopeSummary.svelte` and `src/lib/components/admin/LocaleTabs.svelte`, which these pages render.

**Notes specific to this batch:**
- `requests/[id]` has the largest `dl` in the codebase — it becomes `DescriptionList`, and its `STATUS_LABEL` output becomes a `Badge` keyed by `data.request.status`.
- `agreements/[id]/versions/[versionId]` renders `MarkdownEditor.svelte`, which wraps Milkdown. Restyle only its container border and background; do not touch the editor's own DOM.
- `rules/new` is driven by `admin-access.spec.ts` and `facts.spec.ts` both.

**Step 3 command:**

```bash
pnpm test:e2e tests/e2e/admin-requests.spec.ts tests/e2e/admin-access.spec.ts \
	tests/e2e/admin-groups.spec.ts tests/e2e/admin-agreements.spec.ts \
	tests/e2e/admin-requesters.spec.ts tests/e2e/facts.spec.ts \
	tests/e2e/nda-journey.spec.ts --project=app
```

`nda-journey.spec.ts` is in the list because `seedRequestForAgreement` in `tests/helpers/admin.ts` drives the agreements, groups and documents forms end to end — it is the widest single check that these forms still submit.

**Step 5 commit:**

```bash
git commit -m "refactor(admin): move the access-control pages onto the primitives"
```

---

### Task 10: Batch B — Content (20 files)

**Files:** `documents/+page.svelte`, `documents/new/+page.svelte`, `documents/[id]/+page.svelte`, `documents/categories/+page.svelte`, `controls/+page.svelte`, `controls/new/+page.svelte`, `controls/[id]/+page.svelte`, `controls/groups/+page.svelte`, `certifications/+page.svelte`, `certifications/new/+page.svelte`, `certifications/[id]/+page.svelte`, `subprocessors/+page.svelte`, `subprocessors/[id]/+page.svelte`, `faq/+page.svelte`, `faq/new/+page.svelte`, `faq/[id]/+page.svelte`, `updates/+page.svelte`, `updates/new/+page.svelte`, `updates/[id]/+page.svelte`

(`subprocessors/new/+page.svelte` was done in Task 6 — verify only.)

**Notes specific to this batch:**
- Every `[id]` page here is a translatable content editor built on `LocaleTabs` and `MarkdownEditor`. The locale tab strip becomes `bg-panel-muted` with the active tab in `bg-panel text-accent`; keep its test ids.
- `documents/[id]` has the upload control. Style the file input's wrapper only — a styled `<input type="file">` is a rabbit hole and nothing asked for one.
- `documents/[id]` also renders group checkboxes with `document-group-<slug>` test ids that `seedRequestForAgreement` depends on.

**Step 3 command:**

```bash
pnpm test:e2e tests/e2e/admin-content.spec.ts tests/e2e/admin-documents.spec.ts \
	tests/e2e/admin-upload.spec.ts tests/e2e/admin-groups.spec.ts \
	tests/e2e/portal.spec.ts --project=app
```

`portal.spec.ts` is included because these editors are what publishes portal content; a form that silently stops submitting shows up there.

**Step 5 commit:**

```bash
git commit -m "refactor(admin): move the content editors onto the primitives"
```

---

### Task 11: Batch C — Integrations (9 files)

**Files:** `settings/integrations/+page.svelte`, `settings/integrations/[id]/+page.svelte`, `settings/integrations/AuditSinkPanel.svelte`, `settings/integrations/EgressOffNotice.svelte`, `settings/integrations/EndpointFormError.svelte`, `tokens/+page.svelte`, `tokens/new/+page.svelte`, `labels/+page.svelte` *(done in Task 8 — verify only)*, `facts/+page.svelte`

**Notes specific to this batch:**
- `AuditSinkPanel.svelte` becomes a `Panel` with a `title`. Its coverage and mismatch figures are numbers in a `dl` — `DescriptionList`, and the numeric `dd`s get `class="tabular"`.
- `EgressOffNotice.svelte` and `EndpointFormError.svelte` are notices: `bg-warn-surface text-warn` and `bg-danger-surface text-danger` respectively, inside a `rounded-md border` in the matching tone.
- `tokens/new` shows a token value exactly once. Keep it `font-mono`; the "shown once" warning is `Badge` tone `warn`.
- `facts/+page.svelte` warns when a fact can satisfy no rule — that warning is a `Badge` tone `warn`, and it is the surface built for the bare-domain-versus-wildcard mistake, so do not reword it.

**Step 3 command:**

```bash
pnpm test:e2e tests/e2e/admin-integrations.spec.ts tests/e2e/facts.spec.ts \
	tests/e2e/api.spec.ts --project=app
```

**Step 5 commit:**

```bash
git commit -m "refactor(admin): move the integrations surfaces onto the primitives"
```

---

### Task 12: Batch D — Settings, audit and the dashboard (4 files)

**Files:** `settings/branding/+page.svelte`, `settings/access/+page.svelte`, `audit/+page.svelte`, `+page.svelte`

**Notes specific to this batch:**
- **`settings/branding` has no e2e coverage at all** — no spec mentions the route. It is verified by `pnpm check`, the grep, and the screenshots, and it carries three colour inputs plus a logo upload, so look at it properly in both themes.
- `audit/+page.svelte` is keyset-paginated on `seq` and renders `ip`, `ua` and `meta`. Its "older" control becomes `<Button size="sm">`; the filter row becomes a `Panel`. Nothing about the query changes.
- The dashboard is two lines today. Give it `PageHeader` with `data.staff.name` as the title and `m.admin_dashboard_intro()` as the description — no new content, no new data, no invented widgets.

**Step 3 command:**

```bash
pnpm test:e2e tests/e2e/admin-audit.spec.ts tests/e2e/admin-access.spec.ts \
	tests/e2e/auth.spec.ts --project=app
```

**Step 5 commit:**

```bash
git commit -m "refactor(admin): move the settings, audit and dashboard pages onto the primitives"
```

---

## Task 13: Close it out

**Files:**
- Delete: `src/lib/components/admin/FormField.svelte`, `tests/e2e/visual.spec.ts`
- Create: `tests/unit/admin-palette.test.ts`
- Modify: `docs/superpowers/specs/2026-09-06-admin-visual-design.md` (status line)

**Interfaces:**
- Consumes: everything.
- Produces: the permanent guard that stops the next page added from being ugly again.

- [ ] **Step 1: Write the guard test**

Create `tests/unit/admin-palette.test.ts`:

```ts
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOTS = ['src/routes/(admin)', 'src/lib/components/ui', 'src/lib/components/admin'];

/**
 * Raw palette classes, and the one token that is not a page's to use.
 *
 * The palette entries are what make dark mode work: a page still saying
 * `bg-white` renders a white slab on a dark canvas. `text-ink-faint` is here
 * for a different reason — it clears 3:1 but not 4.5:1, so it belongs to
 * `::placeholder` and `:disabled` inside the primitives and must never carry
 * information (spec §2.2).
 *
 * The lookbehind on that last alternative is what lets the primitives keep
 * `placeholder:text-ink-faint` and `disabled:text-ink-faint` while a bare
 * `text-ink-faint` anywhere — including in a primitive — still fails.
 */
const FORBIDDEN =
	/\b(?:bg-white|bg-black|(?:bg|text|border|divide|ring)-(?:neutral|gray|slate|zinc|stone|red|amber|green|blue|emerald|yellow)-\d{2,3})\b|(?<![:\w-])text-ink-faint\b/;

const files = ROOTS.flatMap((root) =>
	globSync(`${root}/**/*.svelte`, { cwd: fileURLToPath(new URL('../..', import.meta.url)) }).map(
		(relative) => ({
			relative,
			source: readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')
		})
	)
);

describe('the admin area uses the token layer and nothing else', () => {
	it('found the files it is meant to be guarding', () => {
		// A glob that matches nothing passes every assertion below, which is the
		// way this guard dies quietly. 53 admin `.svelte` files exist before this
		// work, less FormField, plus the ten primitives — so 62, and a floor of
		// 55 catches a broken glob without breaking on the next page added.
		expect(files.length).toBeGreaterThan(55);
	});

	it.each(files.map((file) => [file.relative, file.source]))('%s', (relative, source) => {
		const offenders = source
			.split('\n')
			.map((line, index) => [index + 1, line] as const)
			.filter(([, line]) => FORBIDDEN.test(line))
			.map(([number, line]) => `${relative}:${number} ${line.trim()}`);

		expect(offenders).toEqual([]);
	});

	// `Textarea` renders no children, so `<Textarea>{value}</Textarea>` produces an
	// EMPTY field and discards the content. Eleven call sites did exactly that
	// during migration; every one was a translation editor, so it was data loss —
	// open the editor, save for any other reason, and the stored text is gone. Where
	// the field was `required` it also blocked submission with no message.
	//
	// Nothing else catches it. `pnpm check` does not flag unrendered children, the
	// palette regex only reads classes, and the content-editor e2e specs fill every
	// field before saving, so they never assert that stored content renders back.
	// Content belongs in `value={…}`; Svelte forbids a textarea having both a value
	// attribute and child content, so there is no legitimate use of children here.
	it.each(files.map((file) => [file.relative, file.source]))(
		'%s gives Textarea no children',
		(relative, source) => {
			expect(source.includes('</Textarea'), `${relative} passes children to Textarea`).toBe(false);
		}
	);
});
```

- [ ] **Step 2: Run it and read what it finds**

Run: `pnpm test:unit tests/unit/admin-palette.test.ts`
Expected: PASS. If it fails, it names the file and line — fix those, do not widen the pattern.

- [ ] **Step 3: Delete the superseded component**

Run: `grep -rn "admin/FormField" src/`
Expected: no output — all 27 importers moved in Tasks 9–12.

```bash
git rm src/lib/components/admin/FormField.svelte
```

- [ ] **Step 4: Take the final screenshots and look at all twelve**

Run: `pnpm test:e2e tests/e2e/visual.spec.ts --project=app`

Read every file in `screenshots/`. Specifically check: no white slabs in dark; the active nav item is unambiguous on every page; table corners clip; the focus ring is visible when tabbing; `settings/branding`'s three colour inputs are legible in both themes.

- [ ] **Step 5: Remove the harness**

```bash
git rm tests/e2e/visual.spec.ts
```

The `screenshots/` gitignore entry stays — the harness is easy to recreate from this plan, and the entry costs nothing.

- [ ] **Step 6: Run everything**

```bash
pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: all exit 0. `security.spec.ts` is the one to watch — it asserts the CSP and that no public route sets a cookie, and the theme cookie is set only by an admin-authenticated POST.

Then run the unit suite once more shuffled, because file ordering is size-descending by default and a suite that passes because of that ordering passes for no reason:

```bash
pnpm test:unit --sequence.shuffle
```

- [ ] **Step 7: Mark the spec delivered and commit**

In `docs/superpowers/specs/2026-09-06-admin-visual-design.md`, change `**Status:** Proposed` to `**Status:** Implemented 2026-09-06.` and note in §9 that the portal pass remains open.

Add a `PORTAL-VISUAL` entry to `docs/superpowers/backlog.md` carrying §9's list: adopt the primitives on the portal, merge `portal/Badge.svelte` into `ui/Badge.svelte`, decide how `--tc-primary` composes with `--ui-accent`, and give the portal a `prefers-color-scheme` dark palette that three operator-chosen colours cannot break.

```bash
pnpm format
git add -A
git commit -m "feat(admin): guard the token layer, retire FormField, and close out the visual design"
```

---

## Self-Review

**Spec coverage.** §2.1 mechanism → Task 1 (and its test pins it). §2.2 values → Task 1. §2.3 type, density, focus ring, tabular numerals → Task 1 base layer, plus the micro-label treatment in `DataTable` (Task 8) and `DescriptionList` (Task 7). §2.4 branding → Task 5 Step 3. §3.1 layout and the mobile strip → Task 5. §3.2 grouping → Task 4. §3.3 active state → Task 4. §4 primitives → Tasks 6, 7, 8. §5.1 transport → Task 3. §5.2 control → Task 3. §5.3 dark mode as completeness test → the Step 5 of each batch, and Task 13's guard. §6 file list → the File Structure table. §7 sequence → task order. §8 verification → each task's verify steps plus Task 13 Step 6. §9 not-in-this-pass → Task 13 Step 7 puts it in the backlog rather than letting it evaporate.

**Gap found and closed.** §3.2 says the sidebar shows the operator's logo and organisation name, but the admin layout's `load` never fetched branding — Task 5 Step 3 now adds it. Without that step the shell would not compile.

**Type consistency.** `Theme`, `THEMES`, `THEME_COOKIE`, `THEME_COOKIE_OPTIONS`, `parseTheme`, `themeAttribute`, `isAdminRoute`, `safeReturnPath` are defined in Task 2 and used with those exact names in Task 3. `SectionGroup`, `SECTION_GROUPS`, `isSectionActive` are defined in Task 4 and used with those names in Task 5. `Field`/`Input`/`Select`/`Textarea` (Task 6) and `Button`/`Panel`/`PageHeader`/`Badge`/`EmptyState`/`DescriptionList` (Task 7) are referenced by those names in Tasks 8–12. `DataTable`'s props are unchanged, so no call site in Tasks 9–12 needs to know anything new about it.

**Two judgement calls recorded rather than hidden.** `grants` is migrated in Task 7 and `labels` in Task 8, ahead of the batches that would otherwise own them; Tasks 9 and 11 list them as verify-only so no file is touched twice. And `messages/*.json` gains all ten keys in Task 3, including the four group headings Task 4 needs, so only one task edits the catalogues.
