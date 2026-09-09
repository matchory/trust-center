# Admin redesign — Phase 2, Chrome — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the admin console's chrome — a four-group sidebar with icons that scrolls on purpose, a top bar carrying the breadcrumb and the theme control, and the analytics dashboard moved to `/admin/insights` — without changing what any screen does.

**Architecture:** Outside-in, and every step is reversible by a reviewer who dislikes it. The sections registry gains data (`icon`, new group keys) before the layout renders any of it; the layout's sidebar becomes three rows (pinned org block, scrolling nav, pinned user block) before the top bar is extracted; the breadcrumb's mechanism lands before any route populates it. The analytics move goes first because it is the only change with a blast radius outside this phase's files, and finding that out early is worth more than finishing it early.

**Tech Stack:** SvelteKit (Svelte 5 runes), Tailwind v4 (`@theme inline`), `@lucide/svelte` 1.42.0, Drizzle + postgres-js, Vitest (node unit), Playwright.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` — §7 entire, plus §9.8. Five decisions in this plan resolve gaps in that spec rather than following it; Task 8 writes them back into it, and each is flagged **[amends spec]** where it appears.

## Global Constraints

- **Existing `data-testid`s and accessible names are frozen** (spec §10). `staff-email`, `staff-role`, `sign-out`, `theme-light`, `theme-dark`, `theme-system`, `admin-nav-*` and `admin-nav-auditsink-backlog` all survive verbatim, including through the theme control's move to the top bar. New elements get new ids.
- **The nav shows only what the route allows, and a group whose every entry is filtered out renders nothing at all.** An empty "Data" heading would disclose the shape of what an approver is refused. This survives the regroup unchanged.
- **The group label stays a `<p>` with `aria-labelledby`, never a heading.** The Integrations group label and the Integrations page's own `<h1>` are the same word; a real `<h2>` gives the page two same-named accessible headings, which `admin-integrations.spec.ts` caught once already.
- **Every new string lands in `messages/en.json` and `messages/de.json` together**, in the same commit. Keys are sorted; both files keep their existing order.
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- `noUncheckedIndexedAccess` is on: an indexed read is `T | undefined`.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- **Before trusting an e2e result as evidence: `lsof -ti :4173 | xargs kill`.** `reuseExistingServer` is true locally, so a server left listening by an interrupted run serves a stale build and hands you a meaningless pass.
- e2e needs `pnpm dev:up` running. There is **no component test harness** — `vitest` runs in a node environment with no DOM, so "write the failing test" means an e2e test for anything that renders, and a unit test only for plain data (Task 2).

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/routes/(admin)/admin/insights/+page.server.ts` | Create (moved). The four analytics panels' load, verbatim. |
| `src/routes/(admin)/admin/insights/+page.svelte` | Create (moved). The panels and window selector, with retargeted hrefs. |
| `src/routes/(admin)/admin/+page.server.ts` | Replace. A 303 to `/admin/insights` until phase 3 puts the Overview here. |
| `tests/helpers/admin.ts` | Modify. `signInAs`'s landing assertion admits the redirect. |
| `src/lib/admin/sections.ts` | Modify. Four group keys, `icon` per section, the Insights entry. |
| `tests/unit/admin-sections.test.ts` | Create. The registry's shape — groups, icons, placement. |
| `messages/en.json`, `messages/de.json` | Modify. Group labels, Insights, breadcrumb landmark, badge title. |
| `src/app.css` | Modify. The nav's permanently-painted scrollbar. |
| `src/lib/components/admin/AdminTopBar.svelte` | Create. Breadcrumb frame plus the theme form's new home. |
| `src/routes/(admin)/admin/+layout.svelte` | Modify. Three-row sidebar, icons, badge, top bar, theme form removed from the footer. |
| `src/routes/(admin)/admin/+layout.server.ts` | Modify. `openRequestCount` beside `auditSinkBacklog`. |
| `src/lib/server/access/requests.ts` | Modify. `OPEN_REQUEST_STATUSES` and `openRequestCount`. |
| Twelve detail routes' `+page.server.ts` | Modify. Return `breadcrumb`. |
| `tests/e2e/analytics.spec.ts` | Modify. Retarget to `/admin/insights`; assert the redirect. |
| `tests/e2e/admin-audit.spec.ts` | Modify. Replace the nav-fit assertion with §7.2's three. |
| `src/routes/(admin)/admin/grants/+page.svelte` | Modify. `hideBelow` on Firma and Erteilt (§7.4). |
| `tests/e2e/admin-primitives.spec.ts` | Modify. Breadcrumb, the Requests badge, column shedding. |
| `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` | Modify. The five amendments (Task 8). |

---

## Task 1: Move the analytics dashboard to `/admin/insights`

`/admin` is the analytics dashboard today. Spec §9.8 moves it; spec §8's Overview replaces it in phase 3. **Decision [amends spec]: `/admin` becomes a 303 to `/admin/insights` for the duration of phase 2**, rather than a placeholder screen — an inert screen is the promise `REDESIGN-DEFERRED-SURFACES` already argues a console should not make. For one phase the org-block link and the Insights nav entry therefore lead to the same page.

**The blast radius is the reason this task is first.** `signInAs` in `tests/helpers/admin.ts` asserts `toHaveURL(/\/admin$/)` after the OIDC callback, and `src/routes/auth/callback/+server.ts:163` redirects there — so an unadjusted redirect breaks sign-in for every admin spec in the suite. The helper's regex is relaxed to admit both, which stays true when phase 3 restores `/admin`; the callback is not touched, because it should not have to know where the console's front door currently leads.

**Files:**
- Create: `src/routes/(admin)/admin/insights/+page.server.ts` (git mv from `src/routes/(admin)/admin/+page.server.ts`)
- Create: `src/routes/(admin)/admin/insights/+page.svelte` (git mv from `src/routes/(admin)/admin/+page.svelte`)
- Create: `src/routes/(admin)/admin/+page.server.ts`
- Modify: `tests/helpers/admin.ts:43`
- Test: `tests/e2e/analytics.spec.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: the route `/admin/insights`. Task 2's registry entry points at it.

- [ ] **Step 1: Write the failing test**

In `tests/e2e/analytics.spec.ts`, change line 12's target and add the redirect case at the top of the file:

```ts
test('/admin sends an operator to the insights screen', async ({ page }) => {
	// Phase 2 moves the panels (spec §9.8) and phase 3 puts the Overview here
	// (spec §8). A redirect rather than a placeholder, so the org-block link
	// leads somewhere real in between.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');

	await expect(page).toHaveURL(/\/de\/admin\/insights$/);
});
```

Then retarget the existing dashboard case:

```ts
	await gotoAdmin(page, '/de/admin/insights');
```

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/analytics.spec.ts --project=app
```

Expected: FAIL. The new case fails because `/de/admin` still renders the dashboard, and the retargeted case fails on a 404.

- [ ] **Step 3: Move the two files**

```sh
mkdir -p 'src/routes/(admin)/admin/insights'
git mv 'src/routes/(admin)/admin/+page.server.ts' 'src/routes/(admin)/admin/insights/+page.server.ts'
git mv 'src/routes/(admin)/admin/+page.svelte' 'src/routes/(admin)/admin/insights/+page.svelte'
```

- [ ] **Step 4: Retarget the window selector**

In `src/routes/(admin)/admin/insights/+page.svelte`, the window buttons build their own href:

```svelte
					href="{localizePath('/admin/insights', data.locale)}?window={days}"
```

- [ ] **Step 5: Write the redirect**

Create `src/routes/(admin)/admin/+page.server.ts`:

```ts
import { localizePath } from '$lib/i18n/locale';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// The analytics panels moved to /admin/insights (spec §9.8); the Overview that
// will own this path arrives in phase 3 (spec §8). A redirect rather than a
// placeholder screen: an empty page is a promise the console does not keep,
// and both the org-block link and the OIDC callback land here.
//
// localizePath, not resolve: every admin URL is locale-prefixed and
// `/de/admin` is not a route id (see src/hooks.ts).
export const load: PageServerLoad = async ({ locals }) => {
	redirect(303, localizePath('/admin/insights', locals.locale));
};
```

- [ ] **Step 6: Relax the sign-in landing assertion**

In `tests/helpers/admin.ts`, inside `signInAs`:

```ts
	// `/admin` or the page it forwards to. The callback redirects to `/admin`
	// (auth/callback/+server.ts) and phase 2 forwards that to `/admin/insights`
	// until the Overview lands. Both are a successful sign-in, and this stays
	// true when phase 3 restores `/admin` as a real screen.
	await expect(page).toHaveURL(/\/admin(\/insights)?$/, { timeout: 20_000 });
```

- [ ] **Step 7: Run the moved spec and the two specs that touch bare `/admin`**

```sh
pnpm test:e2e tests/e2e/analytics.spec.ts tests/e2e/admin-theme.spec.ts tests/e2e/seo.spec.ts --project=app
```

Expected: PASS. `admin-theme.spec.ts` and `seo.spec.ts` both navigate to `/de/admin`; neither is edited, because Playwright follows the 303 and asserts against the final response. If `seo.spec.ts`'s `x-robots-tag` assertion fails, the header is being set on the redirect rather than the destination — say so rather than working around it, because the layout's `setHeaders` is what every admin response depends on.

- [ ] **Step 8: Commit**

```sh
npx prettier --write 'src/routes/(admin)/admin/+page.server.ts' 'src/routes/(admin)/admin/insights/+page.svelte' tests/e2e/analytics.spec.ts tests/helpers/admin.ts
git add -A
git commit -m "feat(admin): move the analytics dashboard to /admin/insights"
```

---

## Task 2: Regroup the sections registry, with icons and Insights

Spec §7.1: `access` → WORK, `content` unchanged, `integrations` → DATA, API tokens into SETTINGS, and the `audit` group dissolves into SETTINGS' last entry.

Two gaps in §7.1, both resolved here. **Decision [amends spec]: Insights joins DATA.** §7.1 names DATA's members as Integrations, Labels and Facts and never places Insights, but §7.2 counts 21 entries, which only works with it somewhere. The consequence to record: DATA's other three are admin-only and Insights is not, so an approver now sees a DATA group holding Insights alone, where today they see no such group. That is not a disclosure — the page is genuinely theirs — but it is new.

**Decision [amends spec]: the Overview entry is phase 3's, not this phase's.** §7.1 has Overview joining WORK, but the screen behind it is §8, which §12 schedules for phase 3, and Task 1 made `/admin` a redirect. A nav entry pointing at a redirect to its own neighbour is worse than no entry. Phase 2 therefore seats **20** entries; phase 3 adds the twenty-first with the screen under it.

The icons are chosen here rather than taken from the mockups because the mockups are not in the repository (`REDESIGN-MOCKUPS-MISSING`). Every name below was checked against the installed `@lucide/svelte` 1.42.0.

**Files:**
- Modify: `src/lib/admin/sections.ts`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/unit/admin-sections.test.ts` (create)

**Interfaces:**
- Consumes: `/admin/insights` from Task 1.
- Produces: `SectionGroup = 'work' | 'content' | 'data' | 'settings'`; `AdminSection` gains `icon: LucideIcon`. Task 3's layout renders `section.icon`.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-sections.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { ADMIN_SECTIONS, SECTION_GROUPS } from '../../src/lib/admin/sections';

describe('the admin sections registry', () => {
	it('seats every section in a declared group', () => {
		const declared = new Set(SECTION_GROUPS.map((group) => group.key));

		for (const section of ADMIN_SECTIONS) {
			expect(declared).toContain(section.group);
		}
	});

	it('gives every section an icon', () => {
		// The nav renders `section.icon` unconditionally, so a section without
		// one is a runtime error on every admin page rather than a missing
		// glyph on one.
		for (const section of ADMIN_SECTIONS) {
			expect(section.icon, section.path).toBeTypeOf('function');
		}
	});

	it('seats twenty entries — the Overview arrives with its screen in phase 3', () => {
		expect(ADMIN_SECTIONS).toHaveLength(20);
	});

	it('puts Insights in DATA and the audit log last in SETTINGS', () => {
		const insights = ADMIN_SECTIONS.find((section) => section.path === '/admin/insights');
		expect(insights?.group).toBe('data');

		const settings = ADMIN_SECTIONS.filter((section) => section.group === 'settings');
		expect(settings.at(-1)?.path).toBe('/admin/audit');
	});

	it('leaves Insights open to an approver, and the rest of DATA closed', () => {
		// The consequence of seating Insights in DATA: an approver sees the
		// group with one entry in it. The analytics load says why the screen is
		// theirs — an approver working the queue is who benefits most from the
		// funnel.
		const data = ADMIN_SECTIONS.filter((section) => section.group === 'data');
		const open = data.filter((section) => !section.role);

		expect(open.map((section) => section.path)).toEqual(['/admin/insights']);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:unit tests/unit/admin-sections.test.ts
```

Expected: FAIL — `section.icon` is undefined, the group keys are the old five, and there are 19 entries.

- [ ] **Step 3: Rewrite the registry**

Replace the head of `src/lib/admin/sections.ts` down to the end of `ADMIN_SECTIONS`:

```ts
import {
	BadgeCheck,
	Building2,
	ChartLine,
	CircleQuestionMark,
	Contact,
	Database,
	FilePen,
	FileText,
	Inbox,
	Key,
	KeyRound,
	LockKeyhole,
	Megaphone,
	Palette,
	Plug,
	Scale,
	ScrollText,
	ShieldCheck,
	Tags,
	UsersRound,
	type LucideIcon
} from '@lucide/svelte';
import { m } from '$lib/paraglide/messages.js';

export type SectionGroup = 'work' | 'content' | 'data' | 'settings';

/**
 * The sidebar's groups, in display order (spec §7.1).
 *
 * The `audit` group is gone: the audit log is SETTINGS' last entry, which is
 * where A1 puts it, and a one-entry group with no heading was only ever a way
 * of saying that.
 */
export const SECTION_GROUPS: readonly { key: SectionGroup; label: () => string }[] = [
	{ key: 'work', label: () => m.admin_nav_group_work() },
	{ key: 'content', label: () => m.admin_nav_group_content() },
	{ key: 'data', label: () => m.admin_nav_group_data() },
	{ key: 'settings', label: () => m.admin_nav_group_settings() }
];

export interface AdminSection {
	path: string;
	label: () => string;
	/**
	 * The role a section is restricted to. A section without one is open to
	 * every signed-in staff member. The nav hides what the route would refuse,
	 * so an approver is never offered a link that 403s.
	 */
	role?: 'admin' | 'approver';
	/** Which sidebar group the section sits under. One word per entry keeps
	 *  adding a section a one-line change. */
	group: SectionGroup;
	/**
	 * Chosen here rather than read off the mockups, which are not in the
	 * repository (`REDESIGN-MOCKUPS-MISSING`). The nav renders this
	 * unconditionally, so `tests/unit/admin-sections.test.ts` asserts every
	 * entry has one.
	 */
	icon: LucideIcon;
}

/** One entry per section, in the order the admin nav shows them.
 *
 *  Twenty, not §7.2's twenty-one: the Overview entry lands in phase 3 with the
 *  screen behind it, because until then `/admin` only forwards to Insights. */
export const ADMIN_SECTIONS: AdminSection[] = [
	{ path: '/admin/requests', label: () => m.nav_requests(), group: 'work', icon: Inbox },
	{ path: '/admin/grants', label: () => m.nav_grants(), group: 'work', icon: KeyRound },
	{ path: '/admin/rules', label: () => m.nav_rules(), group: 'work', icon: Scale },
	{ path: '/admin/groups', label: () => m.nav_groups(), group: 'work', icon: UsersRound },
	{ path: '/admin/agreements', label: () => m.nav_agreements(), group: 'work', icon: FilePen },
	{ path: '/admin/requesters', label: () => m.nav_requesters(), group: 'work', icon: Contact },
	{ path: '/admin/documents', label: () => m.nav_documents(), group: 'content', icon: FileText },
	{ path: '/admin/controls', label: () => m.nav_controls(), group: 'content', icon: ShieldCheck },
	{
		path: '/admin/certifications',
		label: () => m.nav_certifications(),
		group: 'content',
		icon: BadgeCheck
	},
	{
		path: '/admin/subprocessors',
		label: () => m.nav_subprocessors(),
		group: 'content',
		icon: Building2
	},
	{ path: '/admin/faq', label: () => m.nav_faq(), group: 'content', icon: CircleQuestionMark },
	{ path: '/admin/updates', label: () => m.nav_updates(), group: 'content', icon: Megaphone },
	// Admin only, for the reason the route's own `load` gives: an endpoint URL
	// is where a prospect's name and address get sent (spec §11).
	{
		path: '/admin/settings/integrations',
		label: () => m.admin_integrations(),
		role: 'admin',
		group: 'data',
		icon: Plug
	},
	// Admin only, for the reason the route's own guard gives: a label is what an
	// access rule keys on (spec §4).
	{
		path: '/admin/labels',
		label: () => m.nav_labels(),
		role: 'admin',
		group: 'data',
		icon: Tags
	},
	{
		path: '/admin/facts',
		label: () => m.nav_facts(),
		role: 'admin',
		group: 'data',
		icon: Database
	},
	// No `role`, deliberately: the analytics load says an approver working the
	// queue is who benefits most from the funnel, and they already see requester
	// identities there (spec §3). It is the only entry in DATA an approver sees,
	// so the group renders for them with one item in it.
	{ path: '/admin/insights', label: () => m.nav_insights(), group: 'data', icon: ChartLine },
	{
		path: '/admin/settings/branding',
		label: () => m.admin_branding(),
		group: 'settings',
		icon: Palette
	},
	{
		path: '/admin/settings/access',
		label: () => m.admin_access_settings(),
		group: 'settings',
		icon: LockKeyhole
	},
	// Admin only, for the reason the route's own guard gives: an `activity:read`
	// token reads a superset of what /admin/audit shows (spec §8.1).
	{ path: '/admin/tokens', label: () => m.nav_tokens(), role: 'admin', group: 'settings', icon: Key },
	{
		path: '/admin/audit',
		label: () => m.nav_audit(),
		role: 'admin',
		group: 'settings',
		icon: ScrollText
	}
];
```

`isSectionActive` below is unchanged.

- [ ] **Step 4: Add the messages**

`messages/en.json` — replace `admin_nav_group_access` and `admin_nav_group_integrations`, and add `nav_insights` in key order:

```json
	"admin_nav_group_data": "Data",
	"admin_nav_group_work": "Work",
	"nav_insights": "Insights",
```

`messages/de.json`, the same keys:

```json
	"admin_nav_group_data": "Daten",
	"admin_nav_group_work": "Arbeit",
	"nav_insights": "Auswertungen",
```

Delete `admin_nav_group_access` and `admin_nav_group_integrations` from both files. `SECTION_GROUPS` no longer has a nullable label, so the `label: null` case and its comment go with the `audit` group.

- [ ] **Step 5: Run the unit test and the compiler**

```sh
pnpm test:unit tests/unit/admin-sections.test.ts
pnpm check
```

Expected: PASS, and `pnpm check` clean. `check` compiles the Paraglide messages first, so a key that exists in only one locale fails here rather than at runtime.

The layout does not render icons yet and still reads `group.label ? ... : ...` — it compiles because a non-null label is a narrower type than a nullable one. Task 3 removes the branch.

- [ ] **Step 6: Commit**

```sh
npx prettier --write src/lib/admin/sections.ts tests/unit/admin-sections.test.ts messages/en.json messages/de.json
git add -A
git commit -m "feat(admin): four nav groups, an icon per section, Insights in DATA"
```

---

## Task 3: The nav scrolls, and says so

Spec §7.2. The structure is already most of the way there — the nav is `lg:min-h-0 lg:flex-1 lg:overflow-y-auto` inside an `lg:h-screen lg:overflow-hidden` column — so what changes is that the scroll stops being a failure to avoid and becomes the design. Two things follow: the padding compressions that were fighting for pixels are relaxed back, and the scrollbar is made permanently visible.

**Decision [amends spec]: the scrollbar is styled, and there is no fade.** §7.2 specifies "an always-shown scrollbar and a fade". The scrollbar alone is the direct fix for the failure §7.2 itself names — macOS overlay scrollbars showing nothing until a gesture starts. A *static* fade lies at the end of the list, saying "more below" when there is not; an honest one needs either `animation-timeline: scroll()`, which this suite exercises in Chromium only, or a scroll listener in the layout for a decoration. Neither is worth it next to a scrollbar that is always painted.

**Files:**
- Modify: `src/app.css`
- Modify: `src/routes/(admin)/admin/+layout.svelte`
- Test: `tests/e2e/admin-audit.spec.ts:32-47`

**Interfaces:**
- Consumes: `SECTION_GROUPS` and `AdminSection.icon` from Task 2.
- Produces: the `.admin-nav` class and the three-row sidebar Task 4 puts a top bar beside.

- [ ] **Step 1: Write the failing test**

Replace the whole `the sidebar seats every nav entry without scrolling` test in `tests/e2e/admin-audit.spec.ts` with:

```ts
test('the nav scrolls while the org and user blocks stay put', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	// This replaces an assertion that the sidebar seated every entry without
	// scrolling, which cost a day to establish and is now deliberately false:
	// 20 entries with icons and German labels do not fit at 1440x900, and
	// §7.2 makes the nav a scroll region rather than a rhythm to tune. Do not
	// "fix" this back to a height comparison — it would fail by design.
	//
	// What replaces it is the property that made the old assertion worth
	// having: the last entry must be reachable. Playwright's toBeVisible()
	// passes for an element scrolled out of an overflow container, which is
	// how two entries stayed clipped through thirteen task reviews and a green
	// suite, so reaching it is asserted by scrolling to it and comparing
	// positions rather than by visibility.
	const nav = page.getByRole('navigation');
	const last = page.getByTestId('admin-nav-audit');
	const org = page.getByTestId('admin-org');
	const footer = page.getByTestId('staff-email');

	const orgBefore = await org.boundingBox();
	const footerBefore = await footer.boundingBox();

	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport();

	// The pinned blocks did not travel with the nav's scroll.
	expect((await org.boundingBox())?.y).toBeCloseTo(orgBefore!.y, 0);
	expect((await footer.boundingBox())?.y).toBeCloseTo(footerBefore!.y, 0);

	// And the nav really is the thing that scrolled, rather than the page.
	expect(await nav.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-audit.spec.ts --project=app
```

Expected: FAIL on `admin-org`, which does not exist yet.

- [ ] **Step 3: Give the nav a permanently painted scrollbar**

In `src/app.css`, inside the existing `@layer base` block, after the `:focus-visible` rule:

```css
	/* The nav is a scroll region by design now (spec §7.2), so its scrollbar
	   has to be painted rather than an overlay. macOS shows overlay scrollbars
	   only once a gesture starts, which is exactly how two nav entries hid
	   below the fold and stayed hidden through thirteen reviews and a green
	   suite — nothing on screen said more nav existed.

	   §7.2 also specified a fade. There isn't one: a static fade claims "more
	   below" while you are looking at the last entry, and an honest one needs
	   either scroll-driven animation this suite only exercises in Chromium or
	   a scroll listener in the layout for a decoration. */
	.admin-nav {
		scrollbar-width: thin;
		scrollbar-color: var(--ui-line-strong) transparent;
	}

	.admin-nav::-webkit-scrollbar {
		width: 0.5rem;
		height: 0.5rem;
	}

	.admin-nav::-webkit-scrollbar-thumb {
		border-radius: 9999px;
		background: var(--ui-line-strong);
	}

	.admin-nav::-webkit-scrollbar-track {
		background: transparent;
	}
```

- [ ] **Step 4: Make the sidebar three rows, and render the icons**

In `src/routes/(admin)/admin/+layout.svelte`, replace the sidebar container's classes and the compression comment above them:

```svelte
	<!-- Three rows: the org block and the user block are pinned, and only the
	     nav between them scrolls (spec §7.2). This replaces a column that
	     fought for pixels — py-0.5 on the items, gap-3 on the nav — to seat
	     every entry without scrolling. That ceiling is structural at 20 entries
	     with icons and German labels, so the padding is back to a real touch
	     target and the scroll is the design rather than the failure. -->
	<div
		class="flex flex-col gap-4 border-b border-line bg-panel px-4 py-3
			lg:sticky lg:top-0 lg:grid lg:h-screen lg:grid-rows-[auto_1fr_auto] lg:gap-3
			lg:overflow-hidden lg:border-r lg:border-b-0"
	>
		<a href={resolve('/admin')} data-testid="admin-org" class="flex items-center gap-2 px-2">
			{#if data.branding.logoStorageKey}
				<img src="/api/branding/logo" alt={data.branding.organizationName} class="h-6 w-auto" />
			{/if}
			<span class="flex min-w-0 flex-col">
				<span class="truncate text-sm font-semibold">{m.admin_org_title()}</span>
				<span class="truncate text-xs text-ink-muted">{data.branding.organizationName}</span>
			</span>
		</a>
```

The `<nav>` gains the scrollbar class and loses the gap compression:

```svelte
		<nav
			aria-label={m.nav_admin()}
			class="admin-nav flex gap-6 overflow-x-auto lg:min-h-0 lg:flex-col lg:gap-4
				lg:overflow-x-visible lg:overflow-y-auto"
		>
```

The group label loses its `{#if}` — every group has one now:

```svelte
					<p
						id="nav-group-{group.key}"
						class="px-2 text-xs tracking-[0.06em] text-ink-muted uppercase"
					>
						{group.label()}
					</p>
```

and its `aria-labelledby` is unconditional:

```svelte
					<ul class="flex gap-1 lg:flex-col" aria-labelledby="nav-group-{group.key}">
```

The entry itself gains the icon and the restored padding:

```svelte
							<a
								href={localizePath(section.path, data.locale)}
								data-testid="admin-nav-{section.path.split('/').pop()}"
								aria-current={active ? 'page' : undefined}
								class="flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm whitespace-nowrap
									{active ? 'bg-accent-surface font-medium text-accent' : 'text-ink hover:bg-panel-muted'}"
							>
								<!-- Decorative: the label beside it is the accessible name, and
								     an icon that repeated it would be announced twice. -->
								<section.icon size={16} aria-hidden="true" class="shrink-0" />
								{section.label()}
							</a>
```

- [ ] **Step 5: Add the org-title message**

`messages/en.json`: `"admin_org_title": "Trust Center",` — `messages/de.json`: `"admin_org_title": "Trust Center",`. Spec §7.1 asks for two lines, "Trust Center" over the organisation name; the product name is the same string in both locales.

- [ ] **Step 6: Run the test**

```sh
pnpm test:e2e tests/e2e/admin-audit.spec.ts --project=app
```

Expected: PASS, all cases in the file including the approver's refusal.

- [ ] **Step 7: Prove the assertion can fail**

The old assertion's whole value was that it caught a clipped entry. Check the new one has the same property: temporarily change `lg:grid-rows-[auto_1fr_auto]` to `lg:grid-rows-[auto_auto_auto]` — the nav is then sized by content and the sidebar clips instead of scrolling — and re-run. The `scrollTop` assertion must fail. Restore it afterwards.

- [ ] **Step 8: Commit**

```sh
npx prettier --write src/app.css 'src/routes/(admin)/admin/+layout.svelte' tests/e2e/admin-audit.spec.ts messages/en.json messages/de.json
git add -A
git commit -m "feat(admin): the nav scrolls on purpose, with a scrollbar that is always painted"
```

---

## Task 4: The top bar

Spec §7.3. It carries the breadcrumb and takes the theme control out of the sidebar footer, which is what makes 20 entries survivable at all.

**Decision [amends spec]: the breadcrumb's record segment comes from `page.data.breadcrumb`**, which a route's `load` returns. §7.3 shows `Matchory GmbH / Requests / req_01J7Q9` without saying where the last segment comes from, and no admin page sets a `<title>` today, so there is no existing mechanism to reuse. The layout derives the first two segments itself — the organisation name from branding, the section from `ADMIN_SECTIONS` and `isSectionActive` — and appends a third only when the route offers one. A context setter was rejected: the layout renders before its children, so it needs a store plus a hydration-safe initial value, and gets a flash or a mismatch wrong.

This task builds the frame and moves the theme form. Task 5 populates the routes.

**Files:**
- Create: `src/lib/components/admin/AdminTopBar.svelte`
- Modify: `src/routes/(admin)/admin/+layout.svelte`
- Test: `tests/e2e/admin-primitives.spec.ts`

**Interfaces:**
- Consumes: `ADMIN_SECTIONS` and `isSectionActive` from Task 2; the three-row sidebar from Task 3.
- Produces: `page.data.breadcrumb?: string`, which Task 5's routes return. Test ids `admin-breadcrumb` and `admin-breadcrumb-record`.

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
test('the top bar names where you are, and keeps the theme control', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	// Two segments on a list screen: the organisation and the section. The
	// third appears only where a route returns one (spec §7.3).
	const crumb = page.getByTestId('admin-breadcrumb');
	await expect(crumb).toContainText('Grants');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveCount(0);

	// The theme control moved out of the sidebar footer and kept its ids, so
	// nothing that drives it had to change (spec §10).
	await expect(page.getByTestId('theme-dark')).toBeVisible();
	await expect(page.getByTestId('sign-out')).toBeVisible();
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: FAIL — `admin-breadcrumb` does not exist.

- [ ] **Step 3: Write the component**

Create `src/lib/components/admin/AdminTopBar.svelte`:

```svelte
<script lang="ts">
	import { page } from '$app/state';
	import { ADMIN_SECTIONS, isSectionActive } from '$lib/admin/sections';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { THEMES } from '$lib/theme';

	let { organizationName, theme }: { organizationName: string; theme: string } = $props();

	const THEME_LABEL: Record<string, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

	// `isSectionActive` takes a locale-free path; COMPILED_LOCALES rather than
	// the enabled subset, because the prefix is structural.
	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	let section = $derived(ADMIN_SECTIONS.find((entry) => isSectionActive(entry.path, current)));

	// The third segment is the route's to supply, because only the route knows
	// what a record is called — an id in the URL is not a name (spec §7.3).
	// Routes that return nothing get two segments and the <h1> below says the
	// rest.
	let record = $derived(page.data.breadcrumb as string | undefined);
</script>

<div class="flex items-center justify-between gap-4 border-b border-line bg-panel px-8 py-3">
	<!-- aria-label rather than a heading: the page's own <h1> is the heading,
	     and a breadcrumb that announced itself as one would compete with it. -->
	<nav aria-label={m.admin_breadcrumb()} data-testid="admin-breadcrumb" class="min-w-0 text-sm">
		<ol class="flex min-w-0 items-center gap-2 text-ink-muted">
			<li class="truncate">{organizationName}</li>
			{#if section}
				<li aria-hidden="true">/</li>
				<li class="truncate {record ? '' : 'text-ink'}">{section.label()}</li>
			{/if}
			{#if record}
				<li aria-hidden="true">/</li>
				<li data-testid="admin-breadcrumb-record" class="truncate text-ink">{record}</li>
			{/if}
		</ol>
	</nav>

	<form method="POST" action="/admin/theme" class="flex shrink-0 items-center gap-1">
		<!-- Search too, not just the path: /admin/audit carries its filter in
		     the query string, so returning to the bare path silently cleared
		     the filter an auditor had built. `safeReturnPath` already admits a
		     query and is tested for it. -->
		<input type="hidden" name="returnTo" value={`${page.url.pathname}${page.url.search}`} />
		<span class="sr-only">{m.admin_appearance()}</span>
		{#each THEMES as option (option)}
			<button
				name="theme"
				value={option}
				data-testid="theme-{option}"
				aria-pressed={theme === option}
				class="rounded-sm px-2 py-0.5 text-sm text-ink-muted hover:bg-panel-muted
					aria-pressed:bg-accent-surface aria-pressed:text-accent"
			>
				{THEME_LABEL[option]?.() ?? option}
			</button>
		{/each}
	</form>
</div>
```

- [ ] **Step 4: Wire it into the layout**

In `src/routes/(admin)/admin/+layout.svelte`: import the component, delete the theme `<form>` and the `THEME_LABEL` map from the footer (the footer keeps email, role and sign-out), and wrap `<main>`:

```svelte
	<div class="flex min-w-0 flex-col">
		<AdminTopBar organizationName={data.branding.organizationName} theme={data.theme} />

		<main class="mx-auto w-full max-w-[1200px] px-8 py-8">
			{@render children()}
		</main>
	</div>
```

Remove the now-unused `THEMES` and `page` imports only if nothing else in the layout uses them — `page` is still needed for `current`.

- [ ] **Step 5: Add the landmark message**

`messages/en.json`: `"admin_breadcrumb": "Breadcrumb",` — `messages/de.json`: `"admin_breadcrumb": "Brotkrümelnavigation",`.

- [ ] **Step 6: Run the new test and the theme spec**

```sh
pnpm test:e2e tests/e2e/admin-primitives.spec.ts tests/e2e/admin-theme.spec.ts --project=app
```

Expected: PASS. `admin-theme.spec.ts` is **not edited** — it drives `theme-dark` and `theme-system` by test id and asserts the `returnTo` behaviour, and all of that survives the move. If it fails, the move changed behaviour it should not have.

- [ ] **Step 7: Commit**

```sh
npx prettier --write src/lib/components/admin/AdminTopBar.svelte 'src/routes/(admin)/admin/+layout.svelte' tests/e2e/admin-primitives.spec.ts messages/en.json messages/de.json
git add -A
git commit -m "feat(admin): a top bar with the breadcrumb, and the theme control's new home"
```

---

## Task 5: Breadcrumb records on the detail routes

Twelve routes have a record worth naming. Each returns one string from a `load` that already has the row in hand, so no route gains a query.

**Files:**
- Modify, each `+page.server.ts` under `src/routes/(admin)/admin/`: `requests/[id]`, `requesters/[id]`, `groups/[id]`, `agreements/[id]`, `documents/[id]`, `controls/[id]`, `certifications/[id]`, `subprocessors/[id]`, `faq/[id]`, `updates/[id]`, `rules/[id]`, `companies/[domain]`
- Test: `tests/e2e/admin-primitives.spec.ts`

**Interfaces:**
- Consumes: `page.data.breadcrumb` from Task 4.
- Produces: nothing later tasks read.

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
test('a detail route names its record in the breadcrumb', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/requests');

	// Whatever the first row is, opening it must name it — the breadcrumb's
	// third segment is the route's to supply and this is the assertion that
	// says a route actually supplied one.
	//
	// `tr[data-testid^="request-"]`, not a `-row-` id: `DataTable` composes
	// row ids as `{testIdPrefix}-{row.id}` with no `-row-` segment, and this
	// page passes `testIdPrefix="request"`. The `tr` qualifier keeps it off
	// `request-detail-*` ids on other screens.
	const firstRow = page.locator('tr[data-testid^="request-"]').first();
	await firstRow.getByRole('link').first().click();

	await expect(page.getByTestId('admin-breadcrumb-record')).toBeVisible();
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Requests');
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app -g 'names its record'
```

Expected: FAIL — no route returns `breadcrumb`.

- [ ] **Step 3: Return the name from each load**

The pattern, in every one of the twelve — add `breadcrumb` to the object the load already returns, using the same value the page's own `PageHeader` shows as its title, so the bar and the heading never disagree:

```ts
	return {
		request,
		// The breadcrumb's third segment. The same string the <h1> shows, from
		// the row this load already has (spec §7.3).
		breadcrumb: request.email,
		...
	};
```

The value per route. These are each page's actual `PageHeader title` expression, read off the twelve `+page.svelte` files, so the bar and the heading cannot disagree:

| Route | `breadcrumb` |
| --- | --- |
| `requests/[id]` | `request.email` |
| `requesters/[id]` | `requester.email` |
| `groups/[id]` | `group.names[locals.locale] ?? group.slug` |
| `agreements/[id]` | `template.names[locals.locale] ?? template.slug` |
| `documents/[id]` | `document.slug` |
| `controls/[id]` | `control.slug` |
| `certifications/[id]` | `certification.framework` |
| `subprocessors/[id]` | `subprocessor.name` |
| `faq/[id]` | `answer.slug` |
| `updates/[id]` | `post.slug` |
| `rules/[id]` | `rule.pattern` |
| `companies/[domain]` | `detail.domain` |

Two of them are locale-aware. `groups` and `agreements` title themselves `names[locale] ?? slug`, and the load has `locals.locale` to hand — use it rather than a raw column, or switching locale makes the bar disagree with the heading one line below it. The local variable names in each load may differ from the `data.*` names above; the expression is what to match, not the identifier.

- [ ] **Step 4: Run the test**

```sh
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: PASS.

- [ ] **Step 5: Commit**

```sh
npx prettier --write 'src/routes/(admin)/admin/**/+page.server.ts' tests/e2e/admin-primitives.spec.ts
git add -A
git commit -m "feat(admin): detail routes name their record in the breadcrumb"
```

---

## Task 6: The Requests count badge

Spec §7.1: "Requests gains a count badge — the same shape as the `auditSinkBacklog` the layout load already fetches, so it is one more query rather than a new mechanism."

The predicate is extracted rather than inlined, because phase 3's "Waiting for a decision" tile (spec §8.1) counts the same thing. That is the discipline §4 applies to effectiveness and §8.1 applies to expiry, for the same reason: two implementations of one idea eventually disagree, and here they would disagree in public — a badge saying 3 above a tile saying 4.

**Files:**
- Modify: `src/lib/server/access/requests.ts`
- Modify: `src/routes/(admin)/admin/+layout.server.ts`
- Modify: `src/routes/(admin)/admin/+layout.svelte`
- Test: `tests/integration/access-requests.test.ts` (or the file that already covers `listRequestsForAdmin`), `tests/e2e/admin-primitives.spec.ts`

**Interfaces:**
- Consumes: the nav markup from Task 3.
- Produces: `OPEN_REQUEST_STATUSES` and `openRequestCount(db): Promise<number>`, which phase 3's overview module reuses.

- [ ] **Step 1: Write the failing test**

In the integration file that covers admin request queries, add:

```ts
it('counts the requests waiting on a human, and nothing else', async () => {
	// The same predicate phase 3's "Waiting for a decision" tile uses
	// (spec §8.1). `unverified` is not waiting on staff — nobody has proven
	// they control the address yet — and a decided request is not waiting at
	// all.
	const count = await openRequestCount(db);

	expect(count).toBe(2);
});
```

Seed the fixture with one `pending`, one `info_requested`, one `unverified` and one `approved`, scoped to rows this file created — the suite shares one database, so an unscoped assertion turns another file's leftovers into this file's failure.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/access-requests.test.ts -t 'waiting on a human'
```

Expected: FAIL — `openRequestCount` is not exported.

- [ ] **Step 3: Write the predicate and the count**

In `src/lib/server/access/requests.ts`:

```ts
/**
 * The statuses that mean a request is waiting on a person.
 *
 * Exported because two surfaces count this: the sidebar's Requests badge and
 * phase 3's "Waiting for a decision" tile (spec §8.1). A second definition
 * would eventually disagree with the first, in public — a badge saying 3 above
 * a tile saying 4.
 *
 * `unverified` is not here: nobody has proven they control that address, so it
 * is waiting on the requester, not on staff.
 */
export const OPEN_REQUEST_STATUSES = ['pending', 'info_requested'] as const;

export async function openRequestCount(db: Db): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.where(inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]));

	return row?.count ?? 0;
}
```

`::int` in the projection, not a bare `count(*)`: `int8` arrives as a string otherwise, and `count` is typed `number`.

- [ ] **Step 4: Run it and watch it pass**

```sh
pnpm test:integration tests/integration/access-requests.test.ts -t 'waiting on a human'
```

Expected: PASS.

- [ ] **Step 5: Fetch it in the layout load**

In `src/routes/(admin)/admin/+layout.server.ts`, add to the returned object:

```ts
		// One indexed count, beside the sink's. Both roles see it: an approver
		// working the queue is exactly who the badge is for.
		openRequests: await openRequestCount(getDb()),
```

- [ ] **Step 6: Render it**

In the layout's nav entry, beside the existing audit-sink marker:

```svelte
							{#if section.path === '/admin/requests' && data.openRequests > 0}
								<!-- Hidden at zero rather than rendered as "0", which is the
								     shape the audit-sink marker already has: a badge is a call
								     to act, and there is nothing to act on. -->
								<span
									data-testid="admin-nav-requests-count"
									class="rounded-sm bg-accent-surface px-1.5 py-0.5 text-xs text-accent-ink"
								>
									{data.openRequests}
								</span>
							{/if}
```

`text-accent-ink` at full opacity, not `/80` — an alpha over the accent measures 4.00:1 and the contrast suite cannot see a composite.

- [ ] **Step 7: Assert it in the e2e suite**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
test('the Requests entry carries a count when something is waiting', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/requests');

	// The fixtures seed pending requests, so the badge must be there. An
	// absence assertion could not fail here — `toHaveCount(0)` is satisfied the
	// instant it is evaluated — so this asserts the badge arrives.
	await expect(page.getByTestId('admin-nav-requests-count')).toBeVisible();
});
```

- [ ] **Step 8: Run both**

```sh
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: PASS. If the badge is absent, check the fixtures actually seed a `pending` request before assuming the query is wrong.

- [ ] **Step 9: Commit**

```sh
npx prettier --write src/lib/server/access/requests.ts 'src/routes/(admin)/admin/+layout.server.ts' 'src/routes/(admin)/admin/+layout.svelte' tests/e2e/admin-primitives.spec.ts
git add -A
git commit -m "feat(admin): the Requests entry carries what is waiting"
```

---

## Task 7: A9's column shedding on the grants table

Spec §7.4's one piece of real work: *"the columns Firma and Erteilt move into the detail view"*. Phase 1 built the mechanism for exactly this — `AdminColumn.hideBelow`, whose doc comment quotes that sentence — and no real screen uses it; today only the dev-only states sheet does. `company` and `grantedAt` on the grants table **are** Firma and Erteilt.

CSS, not TanStack's column visibility, for the reason §5.1 gives: visibility there is JS state, so a no-JS narrow viewport would get every column and a horizontally broken table.

**Files:**
- Modify: `src/routes/(admin)/admin/grants/+page.svelte:15-22`
- Test: `tests/e2e/admin-primitives.spec.ts`

**Interfaces:**
- Consumes: `AdminColumn.hideBelow` and `HIDE_BELOW` from phase 1. Nothing new is produced.

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
test('the grants table sheds two columns at a narrow viewport', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	// Wide: every column. `hideBelow` is a CSS class, so this is about what is
	// painted, not about what the row model contains — which is the point of
	// doing it in CSS (spec §5.1): a no-JS operator sheds the same columns.
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByRole('columnheader', { name: 'Company' })).toBeVisible();
	await expect(page.getByRole('columnheader', { name: 'Granted' })).toBeVisible();

	// Narrow: A9 moves Firma and Erteilt into the detail view.
	await page.setViewportSize({ width: 640, height: 900 });
	await expect(page.getByRole('columnheader', { name: 'Company' })).toBeHidden();
	await expect(page.getByRole('columnheader', { name: 'Granted' })).toBeHidden();

	// And the ones that stay, stay — a shed column must not take the table
	// with it.
	await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible();
});
```

Check the three header strings against `messages/en.json` before running — they come from `m.admin_company()`, `m.admin_granted_at()` and `m.admin_status()`, and this test asserts the rendered text.

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app -g 'sheds two columns'
```

Expected: FAIL at the narrow viewport — both columns are still painted.

- [ ] **Step 3: Declare the breakpoints**

In `src/routes/(admin)/admin/grants/+page.svelte`:

```svelte
	let columns = $derived([
		{ key: 'requester', header: m.admin_requester() },
		// A9: "the columns Firma and Erteilt move into the detail view" (spec
		// §7.4). CSS rather than TanStack column visibility, so a no-JS narrow
		// viewport sheds them too (spec §5.1).
		{ key: 'company', header: m.admin_company(), hideBelow: 'md' as const },
		{ key: 'scope', header: m.admin_scope() },
		{ key: 'grantedAt', header: m.admin_granted_at(), hideBelow: 'md' as const },
		{ key: 'expiresAt', header: m.admin_expires_at() },
		{ key: 'state', header: m.admin_status() }
	]);
```

`as const` on each: without it the array's inferred element type widens `hideBelow` to `string`, which does not satisfy `AdminColumn`.

- [ ] **Step 4: Run it and watch it pass**

```sh
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: PASS. Then run the grants spec, which was written against a six-column table:

```sh
pnpm test:e2e tests/e2e/admin-access.spec.ts --project=app
```

Expected: PASS — Playwright's default viewport is 1280×720, above the `md` breakpoint, so nothing sheds there. If a case fails, it is asserting a column position rather than a column's content, and the assertion is what needs fixing.

- [ ] **Step 5: Commit**

```sh
npx prettier --write 'src/routes/(admin)/admin/grants/+page.svelte' tests/e2e/admin-primitives.spec.ts
git add -A
git commit -m "feat(admin): the grants table sheds Firma and Erteilt at a narrow viewport"
```

---

## Task 8: Amend the spec, and gate the phase

Four decisions in this plan depart from §7 as written. The spec is the governing document and is cited from code comments, so it says what the code does or it misleads the next reader — the same correction §2.3 already carries from phase 1.

**Files:**
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`
- Modify: `docs/superpowers/backlog.md`

- [ ] **Step 1: Amend §7.1**

Record that Insights joins DATA, and that an approver consequently sees a DATA group holding it alone. Record that the Overview entry lands in phase 3 with its screen, so phase 2 seats 20 entries and phase 3 makes it 21.

- [ ] **Step 2: Amend §7.2**

Replace "an always-shown scrollbar and a fade" with the scrollbar alone, and state why there is no fade: a static one lies at the end of the list, and an honest one costs either a Chromium-only CSS feature or a scroll listener for a decoration.

- [ ] **Step 3: Amend §7.3 and §9.8**

§7.3 gains the breadcrumb's mechanism — `page.data.breadcrumb`, returned by twelve detail routes, with the layout deriving the first two segments. §9.8 gains the redirect and its lifetime.

- [ ] **Step 4: Amend §12**

Phase 2's line records the redirect and the 20-entry nav.

- [ ] **Step 5: Close `NAV-FIT-ZERO-MARGIN`**

Move the entry to *Closed 2026-09-09* with the evidence: the assertion it describes is gone, replaced by §7.2's three properties, and the fragility it warned about — a Chromium bump or one more nav entry flipping a rounding call — cannot recur against an assertion that no longer compares heights.

- [ ] **Step 6: Run the whole suite**

```sh
lsof -ti :4173 | xargs kill
pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: all green. The e2e suite is the phase's real net: §11's contract-preservation rule says every spec but `analytics.spec.ts` should pass on markup this phase rewrote, and the two others this plan edits — `admin-audit.spec.ts`'s nav assertion and `admin-primitives.spec.ts`'s additions — are edits this plan made deliberately, not fallout. A third spec needing a change is a signal that a frozen test id or accessible name moved.

- [ ] **Step 7: Commit**

```sh
npx prettier --write docs/superpowers/specs/2026-09-08-admin-redesign-design.md docs/superpowers/backlog.md
git add -A
git commit -m "docs(admin): amend §7 where phase 2 decided what it left open"
```

---

## Notes for the executor

- **`gotoAdmin`, never `page.goto`, before typing into a form.** A fill landing pre-hydration is this repo's documented silent failure; Svelte 5's `bind:value` adopts a pre-hydration DOM value, so it mostly passes, and "mostly" is what the helper removes.
- **An absence assertion cannot fail.** `expect(locator).toHaveCount(0)` is satisfied the instant it is evaluated. Where this plan asserts something is missing (Task 4's `admin-breadcrumb-record` on a list screen) it is paired in the same test with an assertion that something else is present, which is what makes the pair meaningful.
- **`vitest` orders files by size descending.** If a unit or integration run passes, confirm it still does under `--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=1` before treating it as evidence.
- **Reading a diff tells you what the code says, not what it does.** Every task here ends in a command; run it.
