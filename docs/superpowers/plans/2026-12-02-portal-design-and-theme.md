# Portal design and theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the public portal a designed, accessible, plain-language interface (direction A, "the register") and widen operator branding into a real theme, with Matchory as the first theme.

**Architecture:** The `branding` setting grows new optional fields; `brandingCss()` keeps deriving colour ramps server-side and additionally emits an action ramp, corner and weight variables and `@font-face` rules for uploaded files served same-origin. The portal gets its own small set of Svelte primitives and a type scale scoped to `.portal-shell`; the console is touched only where the theme or new settings reach it. Access decisions, grants and audit rules are unchanged: "Download all" is a second caller of one extracted delivery function.

**Tech Stack:** SvelteKit (Svelte 5 runes, adapter-node), Tailwind v4, Postgres via Drizzle + postgres-js, Paraglide messages, Vitest, Playwright. New dependencies: `@fontsource-variable/atkinson-hyperlegible-next` (OFL-1.1, verified on npm at 5.3.0), `fflate` (zip), `@axe-core/playwright` (dev).

**Spec:** `docs/superpowers/specs/2026-12-02-portal-design-and-theme.md`. Read it with the figures `docs/design/portal/P1-home.png` to `P4-your-documents.png` before any task. Section numbers below ("§6.2") refer to that spec.

## Global Constraints

- All of the repository's `CLAUDE.md` applies. Read "Things that have already cost somebody a day" before writing a test.
- No cookie on any public route; no third-party origin; CSP stays as configured in `vite.config.ts`. Every portal page and the request flow work with JavaScript disabled.
- `/branding.css` loads before `app.css`: overrides are emitted under `:root:root`, and override the `--ui-light-*` / `--ui-dark-*` ramps, never the active alias. No `--tc-` in `app.css`.
- Portal hrefs go through `localizePath()`. Every UI string is a message in `messages/en.json` and `messages/de.json`; German addresses the visitor as "Sie". Vocabulary is the table in §5.5, verbatim.
- Sentence case, no all-caps labels, no emoji, no exclamation marks. A button names what happens.
- Existing `data-testid` values stay unless a task says otherwise.
- Stored `branding` values from before this work must still parse; every new field has a default.
- Requester personal data appears in `audit_event` only in `ip`, `ua`, `actor_id`.
- A cross-route form is a plain native POST (no `use:enhance`).
- Migrations: `pnpm db:generate`, read the SQL, keep `drizzle/meta/` consistent, must apply to a fresh database.
- Matchory's logo files are not committed. Test fixtures use invented assets.
- `docs/superpowers/` is excluded by the author's global gitignore: use `git add -f` for files under it.
- Commits follow the repository's style (`feat(portal): …`, `test: …`) and end with the attribution trailers the session provides.
- Before trusting an e2e result: `lsof -ti :4173 | xargs kill`. Never use `--repeat-each`.

## Review Focus

Conditions the spec implies but does not spell out. Each is pinned by a test in the task named.

1. **Long strings at 390px.** A 120-character organisation name, a long German compound in a document title and a nine-entry navigation must wrap, not overflow: no horizontal scroll on any portal page. (Task 16)
2. **Hostile and empty search input.** `'`, `%`, `:*`, `<script>`, 500 characters, whitespace only and a missing `q` each return a 200 page, never a 500, and never unescaped markup. (Task 14)
3. **A theme with missing pieces.** Only the 400 weight uploaded; a font file whose storage object has been deleted; an accent of `#ffffff` or `#000000`: the portal still renders readable text with a visible focus ring, and the font route answers 404 rather than 500. (Tasks 1, 3)
4. **"Download all" with a document that cannot be delivered.** One ready document's file is missing from storage, or access lapses between page load and click: the response is a 404 with no partial zip and no audit event for undelivered files. (Task 13)
5. **Request page extremes.** No requestable document at all, and forty of them: the first shows only "Everything available to my company" with an explanation; the second stays a plain list with every item reachable by keyboard. A `?document=` value that is not a requestable document is ignored silently. (Task 12)

## File Structure

New files, by responsibility:

| Path | Responsibility |
| --- | --- |
| `src/lib/server/content/theme.ts` | Action ramp, theme validation, `@font-face` generation. Colour maths helpers move here from `branding.ts` only if needed by both; otherwise import. |
| `src/lib/server/content/posture.ts` | Posture statements: public list, admin CRUD. |
| `src/lib/server/content/presence.ts` | Which portal sections have published content. |
| `src/lib/server/content/search.ts` | Portal search query. |
| `src/lib/server/access/portal-settings.ts` | Response time and personal-email notice settings. |
| `src/lib/server/delivery/bundle.ts` | Zip of a requester's ready documents. |
| `src/lib/server/db/schema/posture.ts` | `posture_statement`, `posture_statement_translation`. |
| `src/lib/portal/words.ts` | Tier and control-status wording (§5.5). |
| `src/lib/components/portal/*.svelte` | Portal primitives (Task 6). |
| `src/routes/(portal)/+layout.server.ts` | Section presence for the shell. |
| `src/routes/(portal)/search/` | Search page. |
| `src/routes/(portal)/access/documents/all/+server.ts` | "Download all". |
| `src/routes/api/branding/font/[weight]/+server.ts`, `src/routes/api/branding/logo-dark/+server.ts` | Theme assets. |
| `src/routes/.well-known/security.txt/+server.ts` | `security.txt`. |
| `src/routes/(admin)/admin/posture/` | Console list and editor for posture statements. |
| `tests/helpers/theme.ts`, `tests/helpers/a11y.ts`, `tests/helpers/portal.ts` | Fixture theme, axe assertion, portal content seed. |

---

## Phase A: the theme

### Task 1: Theme fields, action ramp and validation

**Files:**
- Modify: `src/lib/server/content/branding.ts`
- Create: `src/lib/server/content/theme.ts`
- Test: `tests/unit/branding.test.ts`, `tests/unit/theme-action.test.ts`

**Interfaces:**
- Produces, on `Branding` (all optional in storage, defaults in brackets): `actionColor: string | null` [null], `cornerStyle: 'crisp' | 'soft'` ['soft'], `bodyWeight: 'light' | 'regular'` ['regular'], `fonts: Partial<Record<'300'|'400'|'500'|'600'|'700', { storageKey: string; contentType: string; sha256: string }>>` [{}], `darkLogoStorageKey: string | null`, `darkLogoContentType` (same enum as the logo) [null], `securityContactEmail: string | null`, `vulnerabilityPolicyUrl: string | null` (https), `statusPageUrl: string | null` (https), `savedAt: string | null` (ISO timestamp, written by `setBranding`).
- Produces: `primaryColor` default becomes `'#1c6b80'`; `surfaceColor` default `'#ffffff'`; `inkColor` default `'#14181f'`.
- Produces in `theme.ts`:
  - `interface ActionRamp { action: string; actionHover: string; actionInk: string }`
  - `actionRamp(branding: Pick<Branding, 'primaryColor' | 'actionColor' | 'inkColor'>): { light: ActionRamp; dark: ActionRamp } | null` (null when no ink reaches 4.5:1)
  - `type ThemeIssue = { field: 'actionColor' | 'surfaceColor' | 'inkColor'; reason: 'action-contrast' | 'surface-too-dark' | 'ink-contrast' }`
  - `themeIssues(branding: Branding): ThemeIssue[]`

- [ ] **Step 1: Write the failing tests**

In `tests/unit/branding.test.ts` add: a stored value containing only the pre-change keys parses and yields the defaults above; `vulnerabilityPolicyUrl` and `statusPageUrl` reject `http://`.

In `tests/unit/theme-action.test.ts` (recompute contrast with `contrastRatio` from `src/lib/contrast.ts`, as `branding-accent.test.ts` does):

```ts
it('keeps a bright action colour and picks the ink that reads on it', () => {
	const ramp = actionRamp({ primaryColor: '#1e8ea5', actionColor: '#e89500', inkColor: '#00162e' })!;
	expect(ramp.light.action).toBe('#e89500');
	expect(ramp.light.actionInk).toBe('#00162e');
	expect(contrastRatio(ramp.light.action, ramp.light.actionInk)).toBeGreaterThanOrEqual(4.5);
});
it('falls back to the accent when no action colour is set', () => {
	const ramp = actionRamp({ primaryColor: '#1c6b80', actionColor: null, inkColor: '#14181f' })!;
	expect(ramp.light.actionInk).toBe('#ffffff');
});
it('returns null when neither ink nor white reaches 4.5:1', () => {
	expect(actionRamp({ primaryColor: '#1c6b80', actionColor: '#808080', inkColor: '#707070' })).toBeNull();
});
it('reaches 4.5:1 for ink on action and on hover across 512 colours that are accepted', () => { /* sRGB cube sweep, skip nulls */ });
it('reports a dark surface, a weak ink and an unusable action colour', () => {
	expect(themeIssues(parseBranding({ surfaceColor: '#333333' }))).toContainEqual({ field: 'surfaceColor', reason: 'surface-too-dark' });
	expect(themeIssues(parseBranding({ inkColor: '#999999' }))).toContainEqual({ field: 'inkColor', reason: 'ink-contrast' });
	expect(themeIssues(parseBranding({ actionColor: '#808080', inkColor: '#707070' }))).toContainEqual({ field: 'actionColor', reason: 'action-contrast' });
	expect(themeIssues(parseBranding({}))).toEqual([]);
});
```

- [ ] **Step 2: Run** `pnpm test:unit tests/unit/branding.test.ts tests/unit/theme-action.test.ts`. Expected: FAIL, `actionRamp` not exported.

- [ ] **Step 3: Implement.** Thresholds from the spec §4.3: surface relative luminance at least 0.85; ink at least 7:1 against both the surface and `#ffffff`; action ink is whichever of `inkColor` and `#ffffff` has the higher contrast against the action colour, and must reach 4.5:1. Light `actionHover`: same rule as the accent's hover in `accentRamp` (darker where there is room, lighter where there is not), re-checked against the chosen ink. Dark ramp: the action colour moved into the same luminance band the dark accent uses (`DARK_ACCENT_MIN_LUMINANCE`…`DARK_ACCENT_MAX_LUMINANCE`), ink `#0e1116`. `themeIssues` is not called from `parseBranding`.

- [ ] **Step 4: Run the same command.** Expected: PASS. Also run `pnpm test:unit tests/unit/branding-accent.test.ts`: PASS unchanged.

- [ ] **Step 5: Commit** `feat(theme): action colour, corner and weight fields, and theme validation`.

### Task 2: Token layer, product typeface and the emitted stylesheet

**Files:**
- Modify: `src/app.css`, `src/lib/server/content/branding.ts` (`brandingCss`), `src/lib/server/content/theme.ts`, `src/lib/components/ui/Button.svelte`, `src/routes/+layout.svelte` (font import), `package.json`
- Test: `tests/unit/theme-tokens.test.ts`, `tests/unit/branding-accent.test.ts`, `tests/unit/theme-css.test.ts`

**Interfaces:**
- Consumes: `actionRamp`, `Branding` fields from Task 1.
- Produces in `app.css`: `--ui-light-action`, `--ui-light-action-hover`, `--ui-light-action-ink` and the `--ui-dark-*` three, aliased as `--ui-action*` and exposed as `--color-action`, `--color-action-hover`, `--color-action-ink`. Defaults equal the default accent's values.
- Produces in `app.css`: `--ui-radius` (default `8px`), `--ui-body-weight` (default `400`), `--ui-font-portal` (default `'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif`), and a portal type scale applied under `.portal-shell` with these utility classes: `.p-title` 34px/700/1.2, `.p-section` 26px/700/1.2, `.p-group` 17px/600, `.p-lead` 16.5px, `.p-body` 15px/1.6 (the shell's default), `.p-small` 13.5px, `.p-th` 12.5px/500. `.portal-shell` sets `font-family: var(--ui-font-portal)` and `font-weight: var(--ui-body-weight)`. Below 900px `.p-title` is 28px.
- Produces: `Button.svelte` gains `variant="action"` (`bg-action text-action-ink hover:bg-action-hover`), radius from `--ui-radius` when inside `.portal-shell`.
- Produces: `fontFaceCss(fonts: Branding['fonts']): string` in `theme.ts`; `brandingCss(branding)` appends the action ramp (when not null), `--ui-radius: 4px|8px`, `--ui-body-weight: 300|400`, and, when `fonts['400']` exists, the `@font-face` rules plus `--ui-font-portal: 'Operator', <product default>`. Font URLs are `/api/branding/font/{weight}?v={sha256 first 12 chars}`.
- Produces: the default accent ramp literals in `app.css` change from the green `#1f7a5a` family to the ramp `accentRamp('#1c6b80')` returns, so an unthemed console and portal agree.

- [ ] **Step 1: Write the failing tests.** `theme-tokens.test.ts`: the alias count assertion goes from eighteen to twenty-one; the existing contrast suites gain "text on a filled action reaches 4.5:1" for both ramps. `theme-css.test.ts`:

```ts
it('emits one @font-face per uploaded weight with a versioned same-origin URL', () => {
	const css = brandingCss(parseBranding({ fonts: { '400': { storageKey: 'k', contentType: 'font/woff2', sha256: 'abcdef0123456789' } } }));
	expect(css).toContain(`src: url(/api/branding/font/400?v=abcdef012345) format('woff2')`);
	expect(css).toContain('font-display: swap');
	expect(css).toMatch(/--ui-font-portal: 'Operator',/);
});
it('emits no font rules and no font variable without a 400 weight', () => {
	const css = brandingCss(parseBranding({ fonts: { '700': { storageKey: 'k', contentType: 'font/ttf', sha256: 'a'.repeat(64) } } }));
	expect(css).not.toContain('@font-face');
});
it('maps corner style and body weight', () => {
	const css = brandingCss(parseBranding({ cornerStyle: 'crisp', bodyWeight: 'light' }));
	expect(css).toContain('--ui-radius: 4px');
	expect(css).toContain('--ui-body-weight: 300');
});
it('writes the action ramp into the ramp layer under the doubled selector', () => {
	const css = brandingCss(parseBranding({ actionColor: '#e89500', inkColor: '#00162e' }));
	expect(css).toMatch(/:root:root \{[^}]*--ui-light-action: #e89500/s);
	expect(css).not.toMatch(/--ui-action:/);
});
```

- [ ] **Step 2: Run** `pnpm test:unit tests/unit/theme-css.test.ts tests/unit/theme-tokens.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `pnpm add @fontsource-variable/atkinson-hyperlegible-next`; import its CSS once in `src/routes/+layout.svelte` so Vite bundles the files same-origin. `format()` hint by content type: `font/woff2`→`woff2`, `font/woff`→`woff`, `font/ttf`→`truetype`, `font/otf`→`opentype`. The console's `.admin-shell` keeps Tailwind's `--font-sans`; do not set a font on `:root`.
- [ ] **Step 4: Run** `pnpm test:unit` and `pnpm check`. Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `feat(theme): action tokens, portal type scale and the product typeface`.

### Task 3: Font and dark-logo upload and delivery

**Files:**
- Create: `src/routes/api/branding/font/[weight]/+server.ts`, `src/routes/api/branding/logo-dark/+server.ts`
- Modify: `src/routes/(admin)/admin/settings/branding/+page.server.ts`
- Test: `tests/integration/branding-assets.test.ts`

**Interfaces:**
- Consumes: `Branding.fonts`, `darkLogoStorageKey`, `getStorage()`, `newStorageKey()`.
- Produces: `GET /api/branding/font/{300|400|500|600|700}` streams the stored file with its content type, `cache-control: public, max-age=31536000, immutable`, `x-content-type-options: nosniff`; 404 for an unknown weight, an unset weight, or a missing storage object. `GET /api/branding/logo-dark` mirrors the existing logo route.
- Produces: the branding action accepts file fields `font300`…`font700` and `logoDark`, and checkbox fields `removeFont300`…`removeFont700`, `removeLogoDark`. Font files: at most 1 MB, type decided by magic bytes (`wOF2`, `wOFF`, `\x00\x01\x00\x00`, `OTTO`), never by the uploaded filename. A font upload without a 400 weight present or in the same submission fails with `fail<AdminActionFailure>(400, { field: 'font400' })`. Replaced and removed objects are deleted from storage after the setting is saved.

- [ ] **Step 1: Write the failing tests** (pattern: `tests/integration/delivery-serve.test.ts` with `tests/helpers/request-event.ts`): a stored 400 weight is served with the immutable header; weight `450` is 404; a weight whose storage object was deleted is 404, not 500; `logo-dark` unset is 404.
- [ ] **Step 2: Run** `pnpm test:integration tests/integration/branding-assets.test.ts`. Expected: FAIL, route module not found.
- [ ] **Step 3: Implement** the two routes and the action changes.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(theme): serve uploaded typeface files and a dark-ground logo`.

### Task 4: Settings screens for the theme and the two access settings

**Files:**
- Modify: `src/routes/(admin)/admin/settings/branding/+page.svelte` and `+page.server.ts`, `src/routes/(admin)/admin/settings/access/+page.svelte` and `+page.server.ts`, `messages/en.json`, `messages/de.json`
- Create: `src/lib/server/access/portal-settings.ts`
- Test: `tests/integration/setting.test.ts` (extend), `tests/e2e/admin-branding.spec.ts` (extend), `tests/e2e/admin-access.spec.ts` (extend)

**Interfaces:**
- Produces in `portal-settings.ts`:
  - `RESPONSE_TIME_DAYS = [1, 2, 3, 5] as const`
  - `responseTimeDays(db: Db): Promise<1 | 2 | 3 | 5 | null>` / `setResponseTimeDays(db, value | null)` under setting key `access.response_time_days`
  - `refusesPersonalEmail(db: Db): Promise<boolean>` / `setRefusesPersonalEmail(db, value: boolean)` under `access.refuses_personal_email`
- Produces: the branding action calls `themeIssues()` on the parsed values and returns `fail<AdminActionFailure>(400, { field, message })` for the first issue; the load returns `issues: ThemeIssue[]` for the stored value so the page can show a warning for a pre-existing bad theme. `setBranding` stamps `savedAt`.
- Produces: audit actions `settings.access.response_time_set` and `settings.access.personal_email_notice_set`, recorded like the existing access settings.
- Test ids: `branding-action-color`, `branding-corner-style`, `branding-body-weight`, `branding-font-{weight}`, `branding-logo-dark`, `branding-security-contact`, `branding-vulnerability-policy`, `branding-status-page`, `branding-issue-{field}`, `branding-security-expires`, `access-response-time`, `access-refuses-personal-email`.

- [ ] **Step 1: Write the failing tests.** Integration: both settings round-trip and default to `null` / `false`. E2E: saving action colour `#808080` with ink `#707070` shows `branding-issue-actionColor` (assert it is visible, not that success is absent); saving `#e89500` with ink `#00162e` succeeds and `/branding.css` contains `--ui-light-action: #e89500`; choosing "2 working days" persists across reload.
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** Every new field gets a one-sentence hint saying what a visitor will see (spec §9). The typeface group states the licence sentence from §4.2. `branding-security-expires` shows `savedAt` plus one year. A "Preview the portal" link opens `localizePath('/', locale)` in a new tab. Keep the page's existing structure; its redesign is a later project.
- [ ] **Step 4: Run** the three files again, after `lsof -ti :4173 | xargs kill`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(settings): theme fields, response time and the personal-email notice`.

### Task 5: Fixture theme, portal seed and the accessibility harness

**Files:**
- Create: `tests/helpers/theme.ts`, `tests/helpers/a11y.ts`, `tests/helpers/portal.ts`, `tests/fixtures/theme/fixture-serif-400.woff2`, `tests/fixtures/theme/fixture-serif-700.woff2`, `tests/fixtures/theme/logo-light.svg`, `tests/fixtures/theme/logo-dark.svg`
- Modify: `package.json`
- Test: `tests/e2e/portal-a11y.spec.ts`

**Interfaces:**
- Produces: `applyFixtureTheme(db): Promise<void>` storing organisation name `Nordwind Logistik`, accent `#7a2e8c`, action `#ffd23f`, ink `#1b1020`, surface `#fffdf8`, `cornerStyle: 'soft'`, `bodyWeight: 'regular'`, both fixture font weights and both logos, security contact `security@nordwind.example`, status page `https://status.nordwind.example`; `resetTheme(db): Promise<void>` restoring `{}`.
- Produces: `expectAccessible(page: Page): Promise<void>`, running `@axe-core/playwright` with tags `wcag2a, wcag2aa, wcag21aa, wcag22aa` and failing with the violation ids and target selectors in the message.
- Produces: `seedPortal(db, opts?: { documents?: number }): Promise<PortalSeed>` creating, scoped to rows it creates and returning their ids: two certifications (one current, one expiring), three document categories with one document per tier (titles and summaries in en and de), two control groups with controls in every status including `not_applicable`, three subprocessors, four public answers and one internal, four updates of different kinds; `cleanupPortal(db, seed)` deleting them in foreign-key order.
- The fixture fonts are any OFL serif subset to Latin, under 60 KB each; record the source and licence in `tests/fixtures/theme/README.md`.

- [ ] **Step 1: Write the failing test.** `portal-a11y.spec.ts`: for the home page in `en`, in light and dark (`page.emulateMedia({ colorScheme })`), under the default theme and under the fixture theme, `expectAccessible(page)`. This spec grows in later tasks; for now it proves the harness against today's home page.
- [ ] **Step 2: Run** `pnpm test:e2e tests/e2e/portal-a11y.spec.ts --project=app`. Expected: FAIL, helper missing.
- [ ] **Step 3: Implement.** `pnpm add -D @axe-core/playwright`. The e2e suite shares one `admin` account and one database: apply the fixture theme in a `test.describe.serial` block and reset it in `afterAll`.
- [ ] **Step 4: Run again.** Expected: PASS. If axe reports violations on the current home page, fix only those that the later tasks would not replace, and list the rest in the commit body.
- [ ] **Step 5: Commit** `test: a second theme, a portal seed and an axe harness`.

---

## Phase B: shell and home

### Task 6: Plain words and the portal primitives

**Files:**
- Create: `src/lib/portal/words.ts`, `src/lib/components/portal/AccessPill.svelte`, `StatusPill.svelte`, `Register.svelte`, `Band.svelte`, `StepsPanel.svelte`, `ChoiceCard.svelte`, `PortalField.svelte`, `ActionLink.svelte`
- Modify: `messages/en.json`, `messages/de.json`, `src/lib/components/ui/Field.svelte` (validation mark)
- Delete: nothing. `portal/Badge.svelte` does not exist in this tree; the spec's "merge" is already done.
- Test: `tests/unit/portal-words.test.ts`, `tests/e2e/admin-primitives.spec.ts` (extend with the `_states` page)

**Interfaces:**
- Produces in `words.ts`:
  - `tierLabel(tier: DocumentTier, where: 'list' | 'request'): string`: list → "Public" / "On request" / "After NDA"; request → "Public" / "Reviewed by our team" / "Needs a signed NDA".
  - `controlStatusLabel(status: Exclude<ControlStatus, 'not_applicable'>): string`: "In place" / "In progress" / "Planned".
  - `isShownControl(status: ControlStatus): boolean` (false for `not_applicable`).
  - `updateKindLabel(kind: UpdateKind): string`.
- Produces components (props are the whole contract):
  - `AccessPill { tier: DocumentTier; where?: 'list' | 'request' }`: `nda` carries a lock icon; tones `public`→accent surface, `request`→warn surface, `nda`→muted panel.
  - `StatusPill { tone: 'ok' | 'warn' | 'danger' | 'neutral'; children }`.
  - `Register { caption: string; columns: { key: string; label: string; hidden?: boolean; align?: 'end' }[]; children }`: a `<table>` in a shadowed panel (1px line in dark mode and print), header cells with `scope="col"`, visually hidden caption, rows supplied as a snippet.
  - `Band { tinted?: boolean; labelledby: string; children }`: a full-width section, tinted with `bg-accent-surface`.
  - `StepsPanel { title: string; steps: { title: string; detail: string; state: 'done' | 'current' | 'later' }[] }`: an `<ol>`; the current step carries `aria-current="step"`.
  - `ChoiceCard { name: string; value: string; checked?: boolean; title: string; description?: string; children? }`: a labelled checkbox card; trailing content (a pill) is the snippet.
  - `PortalField { label: string; hint?: string; error?: string | null; optional?: boolean; children }`: 15px input styling, error tied with `aria-describedby`.
  - `ActionLink { href: string; variant: 'action' | 'outline' | 'text'; children }`.
- Produces: `Field.svelte`'s validation error uses `CircleAlert`, not `TriangleAlert`.
- Message keys: prefix `portal_word_` for the vocabulary. Add both locales.

- [ ] **Step 1: Write the failing test.** `portal-words.test.ts` asserts every member of `DOCUMENT_TIERS`, `CONTROL_STATUSES` (minus `not_applicable`) and `UPDATE_KINDS` has a non-empty label in `en` and `de`, and the exact English strings above.
- [ ] **Step 2: Run** `pnpm test:unit tests/unit/portal-words.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the module and components. Add each component, in every state, to the existing `(admin)/admin/_states` page under a "Portal" heading wrapped in a `.portal-shell` div, so they can be reviewed and screenshotted without content.
- [ ] **Step 4: Run** `pnpm test:unit tests/unit/portal-words.test.ts && pnpm check && pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): plain-word vocabulary and the portal primitives`.

### Task 7: Shell, section presence, staff links and print

**Files:**
- Create: `src/lib/server/content/presence.ts`, `src/routes/(portal)/+layout.server.ts`
- Modify: `src/routes/(portal)/+layout.svelte`, `src/lib/portal/sections.ts`, `src/routes/sitemap.xml/+server.ts`, each of `src/routes/(portal)/{documents,controls,subprocessors,faq,updates}/+page.server.ts`, `src/routes/(admin)/admin/+layout.server.ts`, `src/app.css` (print rules), `tests/e2e/locale.spec.ts`, `tests/e2e/portal.spec.ts`, `tests/e2e/auth.spec.ts`, messages
- Test: `tests/integration/portal-presence.test.ts`, `tests/e2e/portal-shell.spec.ts`

**Interfaces:**
- Produces: `type PortalSectionKey = 'documents' | 'controls' | 'subprocessors' | 'faq' | 'updates'`; `presentSections(db: Db): Promise<Set<PortalSectionKey>>` using one `EXISTS` per section over published content, locale-independent.
- Produces: `(portal)/+layout.server.ts` returns `{ sections: PortalSectionKey[] }` and sets no header. `PORTAL_SECTIONS` loses `/subscribe` and gains a `key: PortalSectionKey` per entry.
- Produces: each section page's load throws `error(404)` when its section is not present. `sitemap.xml` uses `presentSections`.
- Produces: header test ids `nav-overview`, existing `nav-{section}`, `header-request-access`; footer test ids `footer-subscribe`, `footer-security`, `footer-status`. `admin-link-label` and `sign-in` are removed.
- Produces: an anonymous request to any `/admin` route redirects 303 to `/auth/login`.
- Layout rules: content width 1120px, side padding 32px; header order logo, "Trust Center", navigation, language switch, action button; current page marked with `aria-current="page"`; navigation wraps below 900px. Footer ground `bg-ink text-canvas` in light, `bg-panel-muted text-ink` in dark; it shows the dark-ground logo when set, otherwise the light logo on a `bg-panel` chip with `--ui-radius`, otherwise the organisation name. Print (§6.1): hide header navigation, search, buttons and footer links; shadows become 1px lines; `details` content is shown.

- [ ] **Step 1: Write the failing tests.** Integration: with only a published document, `presentSections` is `{documents}`; a draft document does not count. E2E `portal-shell.spec.ts`: with an empty database the navigation shows only Overview and `/en/controls` answers 404; with `seedPortal` all five appear; the footer has no element with test id `sign-in`, asserted by first awaiting `footer-subscribe` visible; anonymous `GET /en/admin` ends on the IdP login page; `page.emulateMedia({ media: 'print' })` hides `header-request-access`.
- [ ] **Step 2: Run** both. Expected: FAIL.
- [ ] **Step 3: Implement.** In `locale.spec.ts` replace the four `admin-link-label` probes with `header-request-access` ("Zugang anfragen" / "Request access"). Tests that clicked the footer links call `signInAsAdmin(page)` or navigate to `/auth/login`.
- [ ] **Step 4: Run** `pnpm test:integration tests/integration/portal-presence.test.ts` and `pnpm test:e2e --project=app`. Expected: PASS for the whole e2e project; this task changes shared chrome.
- [ ] **Step 5: Commit** `feat(portal): the designed shell, hidden empty sections, no staff links in public`.

### Task 8: Posture statements

**Files:**
- Create: `src/lib/server/db/schema/posture.ts`, `src/lib/server/content/posture.ts`, `src/routes/(admin)/admin/posture/+page.svelte`, `+page.server.ts`, `new/+page.svelte`, `new/+page.server.ts`, `[id]/+page.svelte`, `[id]/+page.server.ts`, a migration under `drizzle/`
- Modify: `src/lib/server/db/schema/index.ts`, `src/lib/admin/sections.ts`, `src/lib/admin/audit-subject.ts` (the exhaustive subject map), messages
- Test: `tests/integration/posture.test.ts`, `tests/e2e/admin-content.spec.ts` (extend)

**Interfaces:**
- Produces tables: `posture_statement (id uuid pk, slug text unique, status text check in ('none','current','on_request') default 'none', link_kind text check in ('none','document','section','url') default 'none', link_document_id uuid null references document on delete set null, link_section text null, link_url text null, published boolean default false, position integer default 0, created_at, updated_at)`; `posture_statement_translation (statement_id fk cascade, locale text, label text not null, statement text not null, primary key (statement_id, locale))`.
- Produces in `content/posture.ts`:
  - `interface PublicPostureStatement { id: string; slug: string; label: string; statement: string; status: 'none' | 'current' | 'on_request'; link: { kind: 'document'; documentId: string; fileId: string | null; tier: DocumentTier } | { kind: 'section'; section: PortalSectionKey } | { kind: 'url'; url: string } | null; translationLocale: string; isTranslationFallback: boolean }`
  - `listPublicPostureStatements(db, opts: { locale: string; defaultLocale: string }): Promise<PublicPostureStatement[]>`: published only, by `position`, **at most six**, resolved through `pickTranslation()`; a link to an unpublished document resolves to `null`.
  - `listPostureForAdmin`, `getPostureForAdmin`, `createPosture`, `updatePosture`, `deletePosture`, `setPostureTranslation`, shaped like their `certifications.ts` counterparts.
- Produces: console pages built with `saveMetaAction` / `saveTranslationsAction`, type name `posture` for `translationAction('posture')`; a sidebar entry in the CONTENT group labelled "At a glance" (de "Auf einen Blick") after Certifications.
- Produces: `link_url` must start with `https://`.

- [ ] **Step 1: Write the failing tests.** Integration: seven published statements return six in position order; a statement whose linked document is a draft returns `link: null`; a missing `de` translation falls back with `isTranslationFallback: true`; cleanup scoped to created rows. E2E: create a statement with both translations, publish it, and see its audit entries render a subject sentence (not a raw id) on `/admin/audit`.
- [ ] **Step 2: Run** `pnpm test:integration tests/integration/posture.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `pnpm db:generate`, read the SQL, add the two `check` constraints by hand if Drizzle omitted them.
- [ ] **Step 4: Run** the integration file, `pnpm test:unit tests/unit/audit-subject.test.ts` (the map is exhaustive and must include the new actions) and the e2e file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(content): posture statements for the "where we stand today" panel`.

### Task 9: Home page

**Files:**
- Modify: `src/routes/(portal)/+page.server.ts`, `src/routes/(portal)/+page.svelte`, messages
- Create: `src/lib/server/content/last-updated.ts`
- Test: `tests/integration/last-updated.test.ts`, `tests/e2e/portal.spec.ts` (extend), `tests/e2e/portal-a11y.spec.ts` (extend)

**Interfaces:**
- Consumes: `listPublicCertifications`, `listPublicPostureStatements`, `listPortalDocuments`, `listPublicControlGroups`, `listPublicUpdates`, `presentSections`, primitives from Task 6, `Branding.statusPageUrl`.
- Produces: `portalLastUpdated(db: Db): Promise<Date | null>`, the greatest `updated_at` (or `published_at` for updates) across published portal content.
- Produces: load returns `{ certifications, posture, documents: PublicDocument[] (first five in portal order, flattened across categories), documentCount, controlGroups: { id, name, description, inPlace: number }[], updates: PublicUpdate[] (first three), lastUpdated }`, cache header unchanged.
- Test ids: existing `certifications` and `certification-{slug}` move onto the panel rows; new `stand-panel`, `posture-{slug}`, `stand-status-page`, `stand-last-updated`, `home-search`, `home-documents`, `home-document-{slug}`, `home-controls`, `home-updates`, `home-subscribe-email`, `home-subscribe-send`.
- Copy: title `portal_home_title` "How {organisation} protects your data" (de "So schützt {organisation} Ihre Daten"); lead as in P1 without "supplier"; panel heading "Where we stand today" (de "Unser aktueller Stand"); footer line "Last updated {date}".
- Behaviour: layout per §6.2 and P1. Certification row sentence: issuer, then "Valid until {date}" when `validUntil` is set. Document action is "Download PDF" to `/api/documents/{fileId}` for `public`, otherwise "Request access" to `localizePath('/request')?document={id}`. The panel is omitted when it would have no rows; each lower block is omitted when its section is not present. The subscribe form is a native POST to `localizePath('/subscribe')` with one hidden `topics` input per `UPDATE_KINDS` member. The search form is added in Task 14; leave its place empty.

- [ ] **Step 1: Write the failing tests.** Integration: `portalLastUpdated` is `null` on an empty database and equals the newest seeded row's timestamp. E2E: with `seedPortal`, the panel lists both certifications and the status row under the fixture theme; a `request`-tier row's action href ends `?document=<id>`; the page contains none of the strings `tier`, `nda`, `request tier` in visible text; an empty database shows the title and no panel; submitting the subscribe form lands on the subscribe page's success state.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the integration file, `tests/e2e/portal.spec.ts`, `tests/e2e/seo.spec.ts`, `tests/e2e/portal-a11y.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): the register home page`.

---

## Phase C: content pages

### Task 10: Documents and security controls

**Files:**
- Modify: `src/routes/(portal)/documents/+page.svelte`, `+page.server.ts`, `src/routes/(portal)/controls/+page.svelte`, messages
- Test: `tests/e2e/portal.spec.ts` (extend), `tests/e2e/portal-a11y.spec.ts` (extend)

**Interfaces:**
- Consumes: `Register`, `AccessPill`, `StatusPill`, `words.ts`.
- Produces: documents filter via `?access=public|request|nda` (repeatable); the load filters after fetching so the cache key is the URL; unknown values are ignored. Filter links carry `aria-current="true"` when active and test ids `documents-filter-{tier}`; "Show all" is `documents-filter-all`.
- Produces: document rows keep `category-{slug}`; row test id `document-{slug}`; columns Document, Access, Validity (omitted for a category where no file has dates), Updated, action.
- Produces: controls page omits `not_applicable` controls; a group with no shown control is omitted; group summary "{n} of {m} in place"; evidence links go to the documents page anchor `#document-{slug}`. Test ids `control-group-{slug}`, `control-{slug}`.

- [ ] **Step 1: Write the failing tests.** `?access=nda` shows only the NDA document and marks its filter current; a `not_applicable` control from the seed is absent while its group's summary reads "1 of 2 in place" for the seeded numbers; neither page's visible text contains "monitored".
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** per §6.3, §6.4.
- [ ] **Step 4: Run** the two spec files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): documents and security controls as registers`.

### Task 11: Subprocessors, questions, updates and subscribe

**Files:**
- Modify: `src/routes/(portal)/{subprocessors,faq,updates,subscribe,subscribe/confirm,subscribe/manage}/+page.svelte`, messages
- Test: `tests/e2e/portal.spec.ts`, `tests/e2e/subscribe.spec.ts`, `tests/e2e/portal-a11y.spec.ts` (all extended)

**Interfaces:**
- Consumes: primitives; existing loaders unchanged.
- Produces: subprocessors as a `Register` using the fields `PublicSubprocessor` already has, current and former as two tables; questions as `<details>` per answer grouped by `PublicAnswerGroup`, each with an id anchor; updates as a dated `<ol>` with `updateKindLabel`; subscribe pages using `PortalField` and `ChoiceCard` for topics, each with one sentence on what is sent and how to stop.
- Existing test ids on all six pages are kept.

- [ ] **Step 1: Write the failing tests.** Questions: every seeded public answer is inside a `details` element and the internal one is absent; updates show the kind in words; in print media every `details` body is visible.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** per §6.5 to §6.7.
- [ ] **Step 4: Run** the three spec files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): subprocessors, questions, updates and subscribe`.

---

## Phase D: the request flow

### Task 12: Ask and confirm

**Files:**
- Modify: `src/routes/(portal)/request/+page.svelte`, `+page.server.ts`, messages
- Test: `tests/e2e/request.spec.ts`, `tests/e2e/resume.spec.ts`, `tests/e2e/access-journey.spec.ts`, `tests/e2e/portal-a11y.spec.ts` (all extended)

**Interfaces:**
- Consumes: `responseTimeDays`, `refusesPersonalEmail` (Task 4), `defaultGrantDays`, the config's magic-link lifetime, `ChoiceCard`, `PortalField`, `StepsPanel`, `AccessPill` with `where="request"`, `submitRequest` (unchanged).
- Produces: load additionally returns `{ linkTtlMinutes, grantDays, responseDays, refusesPersonalEmail, preselected: string | null }`, where `preselected` is `?document=` only if it names a requestable document.
- Produces: the form posts `documents` (repeated, one per checked document) and `everything=on`; the action maps `everything` to the blanket tiers the page offered before, so `submitRequest` receives the same `documentIds` / `tiers` shape as today. The raw tier checkboxes and the test ids `request-tier-{tier}` are removed; new test ids `request-document-{slug}`, `request-everything`, `request-steps`, `request-step-review`, `request-personal-email-notice`. `request-email`, `request-submitted`, `resume-*` stay.
- Copy: steps and durations per §6.9. `request-step-review` reads "Usually within {n} working day(s)" only when `responseDays` is set, otherwise carries no duration. The submitted state is P3: it names the address the visitor typed (from the form submission, not from a lookup), the link lifetime, and a "Nothing arrived?" disclosure.

- [ ] **Step 1: Write the failing tests.**
  - `/en/request?document=<request-tier id>` renders that card checked; `?document=<public id>` and `?document=garbage` check nothing and render no error.
  - With no response time set, `request-step-review` contains no digit; after setting 2 it contains "2 working days".
  - With the notice setting on, `request-personal-email-notice` is visible.
  - With JavaScript disabled (`test.use({ javaScriptEnabled: false })`), choosing two documents and submitting reaches `request-submitted`, and the stored request's scope holds exactly those two documents.
  - With no requestable document, only `request-everything` is offered with its explanation; with forty seeded documents, the fortieth card is reachable by keyboard and `expectAccessible` passes.
  - The response body for a known and an unknown email is byte-identical (extend the existing assertion to the new markup).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The address shown on the submitted page comes from the action's own return value.
- [ ] **Step 4: Run** the four spec files and `pnpm test:integration tests/integration/access-requests.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): request documents by name, with the next steps in view`.

### Task 13: Your documents, download all, agreements and failure pages

**Files:**
- Create: `src/lib/server/delivery/bundle.ts`, `src/routes/(portal)/access/documents/all/+server.ts`
- Modify: `src/lib/server/delivery/serve.ts`, `src/routes/(portal)/access/+page.svelte`, `src/routes/(portal)/access/verify/+page.svelte`, `src/routes/(portal)/access/agreements/+page.svelte`, `src/routes/(portal)/access/agreements/[templateId]/+page.svelte`, `package.json`, messages
- Test: `tests/integration/delivery-bundle.test.ts`, `tests/integration/delivery-serve.test.ts` (must stay green), `tests/e2e/access-portal.spec.ts`, `tests/e2e/nda-journey.spec.ts`, `tests/e2e/portal-a11y.spec.ts`

**Interfaces:**
- Produces in `serve.ts`, extracted from the existing body without changing behaviour:
  - `interface DeliveredFile { fileId: string; documentId: string; filename: string; contentType: string; bytes: Uint8Array; audit: { locale: string; version: number; sha256: string; tier: DocumentTier } }`
  - `deliverGatedFile(db: Db, input: { fileId: string; requester: NonNullable<App.Locals['requester']>; locale: string }): Promise<DeliveredFile | null>`: `null` wherever the route answers 404 today (not published, wrong tier, `mayDownload` false, storage object missing). Does not record the audit event.
  - `recordDownload(db: Db, file: DeliveredFile, ctx: { requesterId: string; ip: string | null; ua: string | null }): Promise<void>` writing the existing `document.downloaded` event with the existing `meta`.
  - `serveDocumentFile` uses both for the gated path; the public path is untouched.
- Produces in `bundle.ts`: `bundleReadyDocuments(db: Db, input: { requester: NonNullable<App.Locals['requester']>; locale: string; fileIds: string[]; ip: string | null; ua: string | null }): Promise<{ filename: string; bytes: Uint8Array } | null>`. Delivers every file first; if any is `null`, returns `null` and records nothing; otherwise zips with `fflate`'s `zipSync`, de-duplicates identical filenames with a ` (2)` suffix, records one download event per file, and names the archive `{organisation-slug}-documents-{YYYY-MM-DD}.zip`.
- Produces: `GET /{locale}/access/documents/all` (a static segment beside `[fileId]`): 404 without a requester session; computes the ready file ids exactly as the `/access` load does; rate limit key `download-all:ip`, 10 per hour; 404 when fewer than two files or when the bundle is `null`; headers `content-type: application/zip`, `cache-control: no-store`, `content-disposition: attachment`.
- Produces on `/access` (P4): title, "Shared with {name} at {company}", the end date; an outstanding-agreement notice with the action button first; the register with "Ready" and "Waiting for your NDA" rows; `access-download-all` when two or more are ready; the neutral empty state `access-nothing` with the copy in §6.9; the acceptance records list kept below. Existing test ids on this page are kept.
- Produces on verify: the single failure outcome renders `verify-failed` with "This link no longer works", the explanation and a link to the resume form. No new outcome is added to the action.

- [ ] **Step 1: Write the failing tests.** Integration (`delivery-bundle.test.ts`, scoped cleanup, pattern from `delivery-serve.test.ts`):
  - two granted documents produce a zip whose entries are both PDFs carrying the requester's watermark text, and exactly two `document.downloaded` events with `watermarked: true`;
  - deleting one storage object makes the result `null` and writes **zero** events;
  - a file id outside the requester's grant makes the result `null` and writes zero events;
  - two files with the same filename produce two distinct entries.
  E2E: `access-download-all` is absent with one ready document (assert the single "Download PDF" is visible first) and downloads a `.zip` with two; a requester with a decided-denied request sees `access-nothing` and the page text does not contain "declined" or "denied"; a used link shows `verify-failed`.
- [ ] **Step 2: Run** `pnpm test:integration tests/integration/delivery-bundle.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `pnpm add fflate`. Extract first and run `tests/integration/delivery-serve.test.ts` and `download.test.ts` green before adding the bundle.
- [ ] **Step 4: Run** all files listed above. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): your documents, download all, and designed failure pages`.

---

## Phase E: search, security contact, sweep

### Task 14: Search

**Files:**
- Create: `src/lib/server/content/search.ts`, `src/routes/(portal)/search/+page.server.ts`, `+page.svelte`, `src/lib/components/portal/SearchField.svelte`
- Modify: `src/routes/(portal)/+page.svelte`, `src/routes/(portal)/faq/+page.svelte`, `src/routes/robots.txt/+server.ts`, messages
- Test: `tests/integration/search.test.ts`, `tests/e2e/portal-search.spec.ts`, `tests/e2e/security.spec.ts` (extend)

**Interfaces:**
- Produces: `interface SearchHit { kind: 'document' | 'control' | 'answer' | 'subprocessor' | 'update'; id: string; title: string; excerpt: string | null; href: string /* locale-free path with anchor */; tier?: DocumentTier }`
- Produces: `searchPortal(db: Db, input: { q: string; locale: string; defaultLocale: string }): Promise<{ query: string; hits: SearchHit[] }>`. Normalises `q` (trim, collapse whitespace, cut at 200 characters); an empty query returns no hits without touching the database. Uses `websearch_to_tsquery('simple', …)` combined with a prefix match on the last word, over published content only, in the visitor's locale with the default-locale fallback; at most 50 hits; internal answers and drafts are excluded by the same predicates the public list functions use. The user's text reaches SQL only as a bound parameter.
- Produces: route `/{locale}/search?q=`; `noindex` via `Seo`; `cache-control: private, no-store`; rate limit key `search:ip`, 60 per minute, answering 429 with a designed message `search-throttled`. Test ids `search-input`, `search-results`, `search-hit-{kind}-{id}`, `search-empty`.
- Produces: `SearchField { action: string; value?: string }`, a GET form; a small script focuses it on "/" when no field has focus. Placed on the home page (Task 9's reserved place) and at the top of Questions.
- Produces: `robots.txt` disallows `/*/search`.

- [ ] **Step 1: Write the failing tests.** Integration:

```ts
for (const q of ["'", '%', ':*', '<script>alert(1)</script>', 'a'.repeat(500), '   ', 'iso & | !', '\u0000']) {
	it(`does not throw for ${JSON.stringify(q.slice(0, 20))}`, async () => {
		await expect(searchPortal(db, { q, locale: 'en', defaultLocale: 'en' })).resolves.toBeDefined();
	});
}
```

  plus: a draft document and an internal answer are never returned; a restricted document is returned with its `tier`; `penetr` finds "Penetration test summary"; a `de` query finds the German title and falls back to English content when no German translation exists. E2E: the result page escapes `<script>` in the echoed query; an empty result shows `search-empty` with links to documents and the security contact; a request with no `q` renders the form and no error; the response sets no cookie.
- [ ] **Step 2: Run** `pnpm test:integration tests/integration/search.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** No new index in this task; note in the commit body that the query is a sequential scan over small tables.
- [ ] **Step 4: Run** the three files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): search across public content`.

### Task 15: Security contact and security.txt

**Files:**
- Create: `src/routes/.well-known/security.txt/+server.ts`, `src/lib/server/content/security-txt.ts`
- Modify: `src/routes/(portal)/+layout.svelte`, `src/routes/(portal)/search/+page.svelte`, `src/hooks.ts` or `src/hooks.server.ts` only if locale routing would redirect `/.well-known/*` (verify first), messages
- Test: `tests/unit/security-txt.test.ts`, `tests/e2e/security.spec.ts` (extend)

**Interfaces:**
- Produces: `securityTxt(input: { branding: Branding; baseUrl: string; locales: string[] }): string | null`. `null` without `securityContactEmail` or `savedAt`. Otherwise, in this order: `Contact: mailto:{email}`, `Policy: {url}` when set, `Preferred-Languages: {locales joined by ", "}`, `Canonical: {baseUrl}/.well-known/security.txt`, `Expires: {savedAt + 1 year, ISO 8601 UTC}`.
- Produces: the route answers `text/plain; charset=utf-8` with `cache-control: public, max-age=0, s-maxage=300, must-revalidate`, or 404.
- Produces: footer entry `footer-security` "Report a vulnerability" linking to the policy URL when set, else `mailto:`; `footer-status` linking to `statusPageUrl`.

- [ ] **Step 1: Write the failing tests.** Unit: exact output for a full branding value; `null` without a contact; `Expires` is one year after `savedAt`. E2E: unset → 404 and no footer entry (await `footer-subscribe` first); set → 200, not locale-redirected, no cookie.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test:unit tests/unit/security-txt.test.ts tests/unit/hooks-locale.test.ts` and `tests/e2e/security.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): a security contact and security.txt`.

### Task 16: The sweep

**Files:**
- Modify: `tests/e2e/portal-a11y.spec.ts`, `tests/e2e/shots.spec.ts`, `tests/e2e/security.spec.ts`, `docs/self-hosting.md`, `docs/superpowers/backlog.md`, `CLAUDE.md`
- Create: `tests/e2e/portal-overflow.spec.ts`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Complete the accessibility matrix.** `portal-a11y.spec.ts` covers every portal route (home, documents, controls, subprocessors, faq, updates, subscribe, search with and without results, request, request submitted, verify, verify failed, access with documents, access with nothing, agreements, one agreement) × {light, dark} × {default theme, fixture theme}, in `en`, plus home and request in `de`.
- [ ] **Step 2: Write the overflow test.** `portal-overflow.spec.ts`, at 390×844: with organisation name set to 120 characters and a seeded document titled `Auftragsverarbeitungsvereinbarungsergänzungsdokumentation 2026`, each portal route satisfies

```ts
expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
```

- [ ] **Step 3: Extend the permanent security assertions.** In `security.spec.ts`: the routes `/{locale}/search?q=x`, `/api/branding/font/400`, `/api/branding/logo-dark`, `/.well-known/security.txt` and `/branding.css` set no cookie; every portal page's network log contains only same-origin requests under the fixture theme (which loads fonts).
- [ ] **Step 4: Run** `lsof -ti :4173 | xargs kill; pnpm test:e2e --project=app`. Expected: PASS. Fix what fails in the component that owns it; do not weaken an assertion.
- [ ] **Step 5: Capture.** `shots.spec.ts` gains portal passes at 1440×900 and 390×844, `en` and `de`, light and dark, default and fixture theme, written under `screenshots/portal/`. Run with `SHOTS=1`, then compare home, request, submitted and access against P1 to P4 and list every difference in `docs/superpowers/plans/2026-12-02-portal-design-findings.md` with a verdict of FIX, FILE or AMEND, as phase 6 of the admin redesign did. Apply the FIX rows.
- [ ] **Step 6: Run the whole suite.** `pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e`, then `pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=20261202`. Expected: PASS on both.
- [ ] **Step 7: Documents.** `docs/self-hosting.md`: the theme fields, font licence note, security contact and `security.txt` expiry. `docs/superpowers/backlog.md`: close `PORTAL-DESIGN-PASS`, `PORTAL-TYPE-RESIDUE` and the rest of `NOTICE-GLYPH-COLLISION`; file the three follow-ups in spec §13 and every FILE row. `CLAUDE.md`: add the portal primitives and `words.ts` to Layout, and one entry under "Styling, tokens and branding" for the action ramp ("the action colour is never darkened; its ink is chosen").
- [ ] **Step 8: Commit** `test(portal): accessibility, overflow and no-cookie sweeps; docs`.

---

## Not in this plan

- Entering the Matchory theme in Matchory's deployment (spec §4.6): a configuration step after release, done through the settings screen with the logo and Poppins files from the Matchory Design System.
- Console guided flows and "agreement already on file": separate specs.
