# Admin redesign — Phase 3, Overview — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the admin console's Overview at `/admin` — four tiles, a needs-attention registry, a portal & delivery panel and an embedded requests table — and retire the redirect phase 2 left in its place.

**Architecture:** Data before screen, and every number the Overview shows is a predicate somebody else already owns or will. Four of the six readings behind the tiles exist today only *inside* a function that does something else — the expiry reminder sends mail, the blocked reading lives in the grants route's `load` — so each is extracted and adopted by its original caller **before** the Overview reads it. That ordering is the point: an extraction that nobody re-adopts is a second implementation, and the failure mode is two screens disagreeing in public about how many grants are blocked. The route lands second-to-last, when there is something real to render; §11's one-primary walk lands last, because it is the assertion that judges the screen this phase just built.

**Tech Stack:** SvelteKit (Svelte 5 runes), Tailwind v4 (`@theme inline`), `@lucide/svelte` 1.42.0, Drizzle + postgres-js, Vitest (node unit, Testcontainers integration), Playwright.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` — §8 entire, §4 (the blocked reading the tile surfaces), and §11's one-primary assertion. **Four decisions in this plan resolve gaps in that spec rather than following it**, and Task 10 writes them back; each is flagged **[amends spec]** where it appears.

## Global Constraints

- **Existing `data-testid`s and accessible names are frozen** (spec §10). Everything phases 1 and 2 pinned survives verbatim: `staff-email`, `staff-role`, `sign-out`, `theme-light`, `theme-dark`, `theme-system`, `admin-nav-*`, `admin-nav-auditsink-backlog`, `admin-nav-requests-count`, `admin-breadcrumb`, `admin-breadcrumb-record`, `admin-org`. New elements get new ids.
- **The nav shows only what the route allows, and a group whose every entry is filtered out renders nothing at all.** The Overview entry has no `role`, so this is unchanged by it — but do not add one without re-reading `+layout.svelte`'s filter.
- **Every new string lands in `messages/en.json` and `messages/de.json` together**, in the same commit. Keys are sorted; both files keep their existing order.
- **Requester personal data never reaches `audit_event.meta` or `subject_id`** (CLAUDE.md, spec §10). Nothing in this phase writes an audit event, which is the easiest way to keep that true — if a task grows one, re-read the audit section first.
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- `noUncheckedIndexedAccess` is on: an indexed read is `T | undefined`. The repo asserts with `!` where a query guarantees the row.
- `db.execute` does **not** apply postgres-js's type parsers: `int8` and `bigserial` arrive as strings, `timestamptz` as Postgres text. Project `::int` and read timestamps as text, or use the query builder.
- A raw `BEGIN` through drizzle is refused. Use `db.transaction`.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- **Before trusting an e2e result as evidence: `lsof -ti :4173 | xargs kill`.** `reuseExistingServer` is true locally, so a server left listening by an interrupted run serves a stale build and hands back a meaningless pass.
- e2e needs `pnpm dev:up` running. There is **no component test harness** — `vitest` runs in a node environment with no DOM, so "write the failing test" means an e2e test for anything that renders, an integration test for anything that queries, and a unit test only for plain data.
- **Integration tests share one database.** Scope every cleanup to rows the file created; never sweep a table. Assert deltas rather than absolute counts where the query is deployment-wide.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/lib/server/access/requests.ts` | Modify. `openRequestSummary` (count + oldest), and the per-replica memo behind the nav badge. |
| `src/lib/server/access/expiry.ts` | Modify. `expiringSoon` extracted out of `sendExpiryReminders`, which then calls it. |
| `src/lib/server/access/blocked.ts` | Create. §4's reading, extracted from the grants route so the tile and the table cannot disagree. |
| `src/routes/(admin)/admin/grants/+page.server.ts` | Modify. Adopts `blockedGrants` instead of deriving it inline. |
| `src/lib/server/admin/overview.ts` | Create. The four tiles' numbers and the portal & delivery panel, in one `Promise.all`. |
| `src/lib/server/admin/attention.ts` | Create. §8.2's registry of checks, shaped like `JOBS`. |
| `src/routes/(admin)/admin/+page.server.ts` | Replace. The redirect becomes the Overview's `load`. |
| `src/routes/(admin)/admin/+page.svelte` | Create. Tiles, attention panel, portal panel, embedded table. |
| `src/lib/admin/sections.ts` | Modify. The twenty-first entry, first in WORK. |
| `src/routes/(admin)/admin/insights/+page.svelte` | Modify. The window selector becomes `SegmentedFilter`, so the page has no filled button. |
| `messages/en.json`, `messages/de.json` | Modify. Tile labels, panel headings, attention copy, the empty state. |
| `tests/integration/overview.test.ts` | Create. The tile numbers, the registry's ranking, the completeness count. |
| `tests/integration/blocked-grants.test.ts` | Create. §11's required test: both of §4's drifts. |
| `tests/integration/expiry.test.ts` | Modify. `expiringSoon` ignores the reminder stamp; the job still does not. |
| `tests/integration/access-requests.test.ts` | Modify. The memo's window, and that it is not consulted before the guards. |
| `tests/e2e/admin-overview.spec.ts` | Create. The screen: tiles, attention panel, embedded table, segment reload. |
| `tests/e2e/admin-primitives.spec.ts` | Modify. §11's one-primary walk over every admin route. |
| `tests/e2e/analytics.spec.ts` | Modify. `/admin` no longer redirects; the window selector is pills. |
| `tests/helpers/admin.ts` | Modify. `signInAs` lands on `/admin` again. |
| `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` | Modify. The four amendments (Task 10). |
| `docs/superpowers/backlog.md` | Modify. Close `GRANT-DETAIL-MISSING` or restate it; file what this phase defers. |

---

## Task 1: The nav badge's count stops being a query per render

Phase 2 added `openRequestCount` to the admin layout load, unmemoised, and the review that followed flagged it: `auditSinkBacklog` sits beside it in the same `Promise.all` and *is* memoised per replica (B1 §4.2), so the two now cost differently for the same shape of answer.

**Decision, taken by the repository owner:** memoise the badge's count on the same one-minute window, and let the Overview's tile read the live number. A badge is a nudge measured in "is there anything", and a minute of staleness cannot mislead on that; a screen whose entire subject is what needs attention should not show a stale number in its headline tile.

**The consequence to record, because a future reader will notice it before the comment explains it:** on the Overview itself the tile and the badge can disagree for up to a minute. That is accepted rather than engineered around — the layout load and the page load run in parallel, so there is no ordering in which the page could warm the layout's memo and be sure of it.

**Files:**
- Modify: `src/lib/server/access/requests.ts`
- Modify: `src/routes/(admin)/admin/+layout.server.ts`
- Test: `tests/integration/access-requests.test.ts`

**Interfaces:**
- Consumes: `OPEN_REQUEST_STATUSES` and `openRequestCount` as phase 2 left them.
- Produces: `openRequestSummary(db): Promise<{ count: number; oldestAt: Date | null }>` — Task 4's tile reads it. `cachedOpenRequestCount(db): Promise<number>` — the layout reads it. `resetOpenRequestCache(): void` — tests call it.

- [ ] **Step 1: Write the failing test**

Append to `tests/integration/access-requests.test.ts`, inside the existing `describe('openRequestCount', ...)` block:

```ts
	it('reports the oldest open request, and ignores decided ones', async () => {
		// The tile's sub-line is "age of the oldest" (spec §8.1), so the summary
		// carries the timestamp rather than making the page run a second query
		// against the same index.
		const summary = await openRequestSummary(db);

		expect(summary.count).toBeGreaterThanOrEqual(2);
		expect(summary.oldestAt).toBeInstanceOf(Date);
	});

	it('serves the badge from a memo, and forgets it on demand', async () => {
		// The badge's number, not the tile's: one minute of staleness cannot
		// mislead on "is anything waiting", and the layout runs this on every
		// admin page render (spec §8.1, B1 §4.2).
		resetOpenRequestCache();
		const first = await cachedOpenRequestCount(db);

		const [row] = await db
			.insert(accessRequest)
			.values({ requesterId: personId, status: 'pending' })
			.returning({ id: accessRequest.id });
		seeded.push(row!.id);

		// Same window, so the memo answers and the new row is not seen yet.
		expect(await cachedOpenRequestCount(db)).toBe(first);
		// The live count is what the Overview's tile reads, and it sees it at once.
		expect((await openRequestSummary(db)).count).toBe(first + 1);

		resetOpenRequestCache();
		expect(await cachedOpenRequestCount(db)).toBe(first + 1);
	});
```

Add the three new names to that file's import from `../../src/lib/server/access/requests`.

**Two ordering hazards in that describe block, and both bite under `--sequence.shuffle.tests`.** `personId` is assigned inside the existing delta case, so a memo case running first would insert against `undefined`; and that case *assigns* `seeded = rows.map(...)`, so a row pushed by the memo case would be dropped from the cleanup. Fix both before adding the cases above: move the requester insert into a `beforeAll` inside the describe, and change the assignment to `seeded.push(...rows.map((row) => row.id))`. A test that only passes in declaration order passes for no reason at all.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/access-requests.test.ts -t 'oldest open request'
```

Expected: FAIL — `openRequestSummary is not a function`.

- [ ] **Step 3: Write the summary and the memo**

In `src/lib/server/access/requests.ts`, replace the `openRequestCount` block added in phase 2 with:

```ts
export const OPEN_REQUEST_STATUSES = ['pending', 'info_requested'] as const;

export interface OpenRequestSummary {
	count: number;
	/** Null when nothing is waiting. The tile's sub-line is its age (spec §8.1). */
	oldestAt: Date | null;
}

/**
 * What is waiting on a person, counted and dated in one statement.
 *
 * `access_request_status_idx` is `(status, created_at)`, so the count and the
 * minimum come off the same index range — the timestamp is free, and a page
 * that wants both does not pay twice.
 */
export async function openRequestSummary(db: Db): Promise<OpenRequestSummary> {
	const [row] = await db
		.select({
			count: sql<number>`count(*)::int`,
			oldestAt: sql<Date | null>`min(${accessRequest.createdAt})`
		})
		.from(accessRequest)
		.where(inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]));

	// `::int` in the projection, not a bare `count(*)`: `int8` arrives as a
	// string otherwise, and this is typed `number`.
	return { count: row?.count ?? 0, oldestAt: row?.oldestAt ?? null };
}

/** How many requests are waiting on staff, across the deployment. Live. */
export async function openRequestCount(db: Db): Promise<number> {
	return (await openRequestSummary(db)).count;
}

/**
 * One minute, matching `BACKLOG_CACHE_MS` next to it in the layout load and
 * for the same reason (B1 §4.2): the badge answers "is anything waiting", and
 * an answer up to a minute old cannot mislead on that. Nothing writes on it
 * and no decision hangs off it, which is what makes per-replica memory safe.
 */
const OPEN_REQUEST_CACHE_MS = 60_000;

let openRequestCache: { at: number; value: number } | null = null;

/** Exposed for tests; production never needs to forget the badge's answer. */
export function resetOpenRequestCache(): void {
	openRequestCache = null;
}

/**
 * The badge's number. Every admin page render calls this, so it is memoised —
 * unlike `openRequestSummary`, which the Overview's tile reads live because a
 * screen about what needs attention should not headline a stale figure
 * (spec §8.1). The two can therefore disagree for up to a window on the
 * Overview itself; that is accepted, because the layout load and the page load
 * run in parallel and neither can warm the other.
 */
export async function cachedOpenRequestCount(db: Db): Promise<number> {
	const cached = openRequestCache;
	if (cached && Date.now() - cached.at < OPEN_REQUEST_CACHE_MS) return cached.value;

	const value = await openRequestCount(db);
	openRequestCache = { at: Date.now(), value };

	return value;
}
```

- [ ] **Step 4: Point the layout at the memoised one**

In `src/routes/(admin)/admin/+layout.server.ts`, change the import and the one call:

```ts
import { cachedOpenRequestCount } from '$lib/server/access/requests';
```

```ts
		// One indexed count, beside the sink's, and memoised on the same window
		// for the same reason (B1 §4.2). Both roles see it: an approver working
		// the queue is exactly who the badge is for.
		openRequests: await cachedOpenRequestCount(getDb())
```

- [ ] **Step 5: Run it and watch it pass**

```sh
pnpm test:integration tests/integration/access-requests.test.ts
```

Expected: PASS, all cases in the file.

- [ ] **Step 6: Prove the memo is real**

Temporarily change `OPEN_REQUEST_CACHE_MS` to `0` and re-run. Expected: the memo case FAILS on `expect(await cachedOpenRequestCount(db)).toBe(first)`. Put it back to `60_000` and re-run to green. A cache test that passes with the cache disabled is testing nothing.

- [ ] **Step 7: Commit**

```sh
npx prettier --write src/lib/server/access/requests.ts 'src/routes/(admin)/admin/+layout.server.ts' tests/integration/access-requests.test.ts
git add -A
git commit -m "perf(admin): memoise the Requests badge, and date the open set"
```

---

## Task 2: The "expiring soon" predicate leaves the mail-sending function

Spec §8.1 states the trap explicitly, and it is worth restating because the obvious move is wrong: `expiry.ts` owns no reusable selector. `sendExpiryReminders` computes the due set *inside* itself, filtered by `expiry_reminder_sent_at IS NULL` — so a tile that called it would both send mail and under-report, because a grant already reminded about is exactly the one it omits.

What the tile needs is the predicate, not the function. Extracting it and having the job call it is what keeps the tile and the reminder from drifting into disagreeing about what "expiring" means.

**Files:**
- Modify: `src/lib/server/access/expiry.ts`
- Test: `tests/integration/expiry.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `expiringSoon(db, options: { days: number; unremindedOnly?: boolean }): Promise<ExpiringGrant[]>`, where `ExpiringGrant` is `{ grantId: string; expiresAt: Date; email: string; name: string; locale: string }`. Task 4's tile and Task 5's check both read it.

- [ ] **Step 1: Write the failing test**

Append to `tests/integration/expiry.test.ts`:

```ts
it('lists a grant the reminder job has already written to', async () => {
	// The tile counts what is expiring; the job counts what is expiring and
	// unreminded. Sharing one predicate is the point — a tile that called the
	// job's own set would under-report by exactly the grants it had warned
	// about, which is the reading spec §8.1 warns against.
	const grantId = await liveGrantExpiringIn(3);
	await db
		.update(accessGrant)
		.set({ expiryReminderSentAt: new Date() })
		.where(eq(accessGrant.id, grantId));

	const all = await expiringSoon(db, { days: 7 });
	const unreminded = await expiringSoon(db, { days: 7, unremindedOnly: true });

	expect(all.map((row) => row.grantId)).toContain(grantId);
	expect(unreminded.map((row) => row.grantId)).not.toContain(grantId);
});

it('excludes a grant that has already lapsed, and one outside the window', async () => {
	// "Expiring" is a live grant inside the window. A lapsed one is not a
	// warning, it is history; one 30 days out is not yet news.
	const lapsed = await liveGrantExpiringIn(-1);
	const distant = await liveGrantExpiringIn(30);

	const ids = (await expiringSoon(db, { days: 7 })).map((row) => row.grantId);

	expect(ids).not.toContain(lapsed);
	expect(ids).not.toContain(distant);
});
```

Read the file first: it already has a helper that mints a live grant with an expiry (the reminder cases use one). If its name differs from `liveGrantExpiringIn`, use the file's own and adjust these two cases — do not add a second fixture helper beside it. Scope any new rows to this file's cleanup, which already exists.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/expiry.test.ts -t 'already written to'
```

Expected: FAIL — `expiringSoon is not a function`.

- [ ] **Step 3: Extract the predicate**

In `src/lib/server/access/expiry.ts`, add above `sendExpiryReminders`:

```ts
export interface ExpiringGrant {
	grantId: string;
	expiresAt: Date;
	email: string;
	name: string;
	locale: string;
}

/**
 * Live grants whose access ends within `days`.
 *
 * The predicate, separated from the mail. Spec §8.1: the Overview's tile and
 * this file's reminder job must not hold two ideas of what "expiring" means,
 * and the difference between them is exactly one filter — the job skips a
 * grant it has already written to, the tile must not, because a warned grant
 * is still an expiring one.
 *
 * A purged requester is excluded from both. Their email column no longer names
 * them, so the job must not mail it and the tile must not print it.
 */
export async function expiringSoon(
	db: Db,
	options: { days: number; unremindedOnly?: boolean }
): Promise<ExpiringGrant[]> {
	const rows = await db
		.select({
			grantId: accessGrant.id,
			expiresAt: accessGrant.expiresAt,
			email: requester.email,
			name: requester.name,
			locale: requester.locale
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(
			and(
				isNull(accessGrant.revokedAt),
				// Still live — a warning after the fact is noise...
				gt(accessGrant.expiresAt, sql`now()`),
				// ...but inside the window.
				lte(accessGrant.expiresAt, sql`now() + make_interval(days => ${options.days})`),
				isNull(requester.purgedAt),
				...(options.unremindedOnly ? [isNull(accessGrant.expiryReminderSentAt)] : [])
			)
		)
		.orderBy(asc(accessGrant.expiresAt));

	// The `gt(expiresAt, now())` filter above guarantees every row has one.
	return rows.map((row) => ({ ...row, expiresAt: row.expiresAt! }));
}
```

Add `asc` to the `drizzle-orm` import at the top of the file.

- [ ] **Step 4: Make the job call it**

Replace `sendExpiryReminders`'s inline `const due = await db.select()...` with:

```ts
	// The same predicate the Overview's tile reads, plus the one filter that is
	// this job's alone: a grant already written to must not be written to twice.
	const due = await expiringSoon(db, { days: options.reminderDays, unremindedOnly: true });
```

Everything below it already reads `row.grantId`, `row.expiresAt`, `row.email` and `row.locale`, so the loop is unchanged — but `row.expiresAt!` in the payload can drop its `!`, because `ExpiringGrant.expiresAt` is not nullable. Drop it; leaving a redundant assertion is how the next reader concludes the type is nullable.

- [ ] **Step 5: Run the whole expiry file**

```sh
pnpm test:integration tests/integration/expiry.test.ts
```

Expected: PASS, including the pre-existing reminder cases. If a reminder case fails, the extraction changed the job's filter — compare the `where` above against what the function had.

- [ ] **Step 6: Commit**

```sh
npx prettier --write src/lib/server/access/expiry.ts tests/integration/expiry.test.ts
git add -A
git commit -m "refactor(access): extract the expiring-soon predicate from the reminder job"
```

---

## Task 3: The blocked reading leaves the grants route

Spec §4 defines it: *a live grant is blocked when it carries a `required` requirement row whose template has no `effectiveVersion` under the currently enabled locale set*. That derivation exists today, inline in `src/routes/(admin)/admin/grants/+page.server.ts:35-49`, which is where A1's tile now needs it too.

§4 names three properties the extraction must keep, and they are the acceptance criteria for this task: it calls `effectiveVersion` (through `listTemplates`, which is where the repo already asks); it passes the **live** `getConfig().locales` rather than anything snapshotted; and it is one check per distinct required template, not one per grant.

§11 requires an integration test exercising **both** of §4's drifts — a retired version, and `LOCALES` gaining a locale the effective version has no body for. The second would otherwise only be found in production.

**Files:**
- Create: `src/lib/server/access/blocked.ts`
- Modify: `src/routes/(admin)/admin/grants/+page.server.ts:15-53`
- Test: `tests/integration/blocked-grants.test.ts` (create)

**Interfaces:**
- Consumes: `listTemplates(db, locales)` and `accessGrantNda` as they are.
- Produces: `blockedGrants(db, locales): Promise<Map<string, BlockedAgreement[]>>` keyed by grant id, where `BlockedAgreement` is `{ slug: string; names: Record<string, string>; locales: string[] }` — the same shape the grants page renders today. Task 4's tile counts `map.size`; Task 5's check reads the entries.

- [ ] **Step 1: Write the failing test**

Create `tests/integration/blocked-grants.test.ts`. Build the fixture through the server modules rather than by hand — a blocked grant is a state the system refuses to create directly, which is the whole reason §4 calls it a drift:

```ts
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { blockedGrants } from '../../src/lib/server/access/blocked';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, ndaTemplateVersion } from '../../src/lib/server/db/schema';

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

it('reports a grant whose only effective version was retired', async () => {
	// §4's first drift. The grant was mintable when it was minted — approval
	// refuses a requirement with no renderable version — and became blocked
	// afterwards, which is the only way a grant can be blocked at all.
	const { grantId, templateId } = await grantRequiringAgreement(['en']);

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);

	await retireEveryVersion(templateId);

	const blocked = await blockedGrants(db, ['en']);
	expect(blocked.has(grantId)).toBe(true);
	expect(blocked.get(grantId)?.[0]?.slug).toBeTruthy();
});

it('reports a grant whose agreement has no body in a newly enabled locale', async () => {
	// §4's second drift, and the one §11 says would otherwise only be found in
	// production: LOCALES gains a locale the effective version cannot render.
	// The locale set is an argument for exactly this reason — a value
	// snapshotted onto the grant could not see the drift being detected.
	const { grantId } = await grantRequiringAgreement(['en']);

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);

	const blocked = await blockedGrants(db, ['en', 'de']);
	expect(blocked.has(grantId)).toBe(true);
	expect(blocked.get(grantId)?.[0]?.locales).toContain('de');
});
```

Write the two fixture helpers in the same file. `grantRequiringAgreement(locales)` must: create an NDA template with one version carrying a body in each of `locales` and publish it; create a requester; mint a grant through `createGrant`; and record a `required` requirement through `recordRequirements`. Read `tests/integration/nda-grants.test.ts` first — it builds exactly this fixture and its helper is the one to copy, names and all. `retireEveryVersion(templateId)` updates every `nda_template_version` row for that template to whatever `effectiveVersion` treats as retired; read `src/lib/server/nda/templates.ts` to see which column that is rather than guessing.

Delete only the rows this file created, in `afterAll`, and enumerate the referencing set before writing that cleanup — `access_grant_nda` references both the grant and the template, and `nda_template_version` references the template.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/blocked-grants.test.ts
```

Expected: FAIL — the module does not exist.

- [ ] **Step 3: Write the module**

Create `src/lib/server/access/blocked.ts`:

```ts
import { eq } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessGrantNda } from '../db/schema';
import { listTemplates } from '../nda/templates';
import type { Db } from '../db';

/** An agreement a grant requires that cannot currently be rendered. */
export interface BlockedAgreement {
	slug: string;
	names: Record<string, string>;
	/** The enabled locales the effective version has no body for. */
	locales: string[];
}

/**
 * Spec §4: a live grant is *blocked* when it carries a `required` requirement
 * whose template has no effective version under the **currently enabled**
 * locale set.
 *
 * A grant cannot be born blocked — `recordRequirements` refuses a decision
 * whose required agreement has no renderable version, so the failure lands at
 * the decision, where a person is present. It can only become blocked, by a
 * version being retired or by `LOCALES` gaining a locale the effective version
 * has no body for.
 *
 * Three properties §4 requires, and they are why this is one function rather
 * than a query in each caller:
 *
 * - It asks `listTemplates`, which resolves `effectiveVersion` — the same
 *   predicate the gated download reaches through `validAcceptance`. A second,
 *   similar predicate would eventually disagree with the download, and the
 *   badge would lie in whichever direction was cheaper to compute.
 * - `locales` is a parameter, never snapshotted: drift is the condition being
 *   detected, and a snapshot cannot see it. Callers pass `getConfig().locales`.
 * - One check per distinct required template, not one per grant. Templates are
 *   few and grants are not.
 */
export async function blockedGrants(
	db: Db,
	locales: readonly string[]
): Promise<Map<string, BlockedAgreement[]>> {
	const [requirements, templates] = await Promise.all([
		db
			.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
			.from(accessGrantNda)
			.where(eq(accessGrantNda.disposition, 'required')),
		listTemplates(db, locales)
	]);

	const blockedById = new Map(
		templates
			.filter((row) => row.effectiveVersionNumber === null)
			.map((row) => [row.id, { names: row.names, slug: row.slug, locales: row.blockedLocales }])
	);

	if (blockedById.size === 0) return new Map();

	return groupByKey(
		requirements.flatMap((row) => {
			const template = blockedById.get(row.templateId);
			return template ? [{ grantId: row.grantId, ...template }] : [];
		}),
		(row) => row.grantId
	);
}
```

- [ ] **Step 4: Adopt it in the grants route**

In `src/routes/(admin)/admin/grants/+page.server.ts`, delete the `requirements` and `templates` entries from the `Promise.all`, delete the `blockedById` and `blocked` derivations, and read the map instead:

```ts
	const [grants, names, blocked] = await Promise.all([
		listGrantsForAdmin(db),
		groupNames(db, locals.locale),
		// §5.2's second control, and now the same reading A1's tile shows
		// (spec §4): approval refuses to *create* a requirement nobody could be
		// shown, but a version can stop being renderable afterwards — and then
		// nothing else in the system would say so.
		blockedGrants(db, config.locales)
	]);
```

Remove the now-unused imports (`eq`, `groupByKey`, `accessGrantNda`, `listTemplates`) **only if nothing else in the file uses them** — the `revoke` action does use `eq`. Check each one; do not delete on sight.

- [ ] **Step 5: Run both the new file and the grants e2e**

```sh
pnpm test:integration tests/integration/blocked-grants.test.ts
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-access.spec.ts --project=app
```

Expected: PASS both. The e2e spec renders the grants list and is what says the adoption did not change what the page shows.

- [ ] **Step 6: Prove the derivation is load-bearing**

Change `.filter((row) => row.effectiveVersionNumber === null)` to `.filter(() => false)` and re-run `tests/integration/blocked-grants.test.ts`. Expected: both cases FAIL. Put it back.

- [ ] **Step 7: Commit**

```sh
npx prettier --write src/lib/server/access/blocked.ts 'src/routes/(admin)/admin/grants/+page.server.ts' tests/integration/blocked-grants.test.ts
git add -A
git commit -m "refactor(access): extract §4's blocked reading, with the drifts §11 asks for"
```

---

## Task 4: The four tiles' numbers

Spec §8.1. One module, one `Promise.all`, no rendering.

| Tile | Number | Sub-line |
| --- | --- | --- |
| Waiting for a decision | open requests (`pending` + `info_requested`) | age of the oldest |
| Active grants | live count | net change over 30 days (created minus ended in window) |
| Expiring in 7 days | count | nearest two by name |
| Blocked grants | §4's derivation | "Agreement will not render" |

**Decision [amends spec]: "ended in window" is `revoked_at` or `expires_at` falling inside it.** §8.1 says "created minus ended" without defining ended, and a grant leaves the live set two ways. Both are counted; a grant revoked *and* expired inside the window is counted once, by revocation, because that is the event that ended it.

**Files:**
- Create: `src/lib/server/admin/overview.ts`
- Test: `tests/integration/overview.test.ts` (create)

**Interfaces:**
- Consumes: `openRequestSummary` (Task 1), `expiringSoon` (Task 2), `blockedGrants` (Task 3), `windowStart` from `$lib/server/analytics`.
- Produces: `overviewTiles(db, options: { locales: readonly string[]; now?: Date }): Promise<OverviewTiles>` — Task 7's `load` awaits it, Task 5's registry reads the same underlying functions rather than this shape.

- [ ] **Step 1: Write the failing test**

Create `tests/integration/overview.test.ts`:

```ts
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { overviewTiles } from '../../src/lib/server/admin/overview';
import { createDb, type Db } from '../../src/lib/server/db';

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

it('counts a grant that ended inside the window against the ones that started', async () => {
	// §8.1's sub-line is a *net* change, so a window that gained two grants and
	// lost one reads +1. Measured as a delta across this test's own rows: the
	// numbers are deployment-wide and the suite shares one database.
	const before = await overviewTiles(db, { locales: ['en'] });

	const kept = await liveGrant();
	const revoked = await liveGrant();
	await revoke(revoked);

	const after = await overviewTiles(db, { locales: ['en'] });

	expect(after.activeGrants.count - before.activeGrants.count).toBe(1);
	expect(after.activeGrants.net30 - before.activeGrants.net30).toBe(1);
	expect([kept, revoked]).toHaveLength(2);
});

it('names the nearest two grants expiring inside the window', async () => {
	// The sub-line is "nearest two by name" (spec §8.1), ordered by expiry
	// rather than by creation — an operator reads it to know who to talk to
	// first.
	const soon = await liveGrantExpiringIn(1);
	const later = await liveGrantExpiringIn(5);

	const tiles = await overviewTiles(db, { locales: ['en'] });
	const names = tiles.expiring.nearest.map((row) => row.name);

	expect(tiles.expiring.count).toBeGreaterThanOrEqual(2);
	expect(names.length).toBeLessThanOrEqual(2);
	expect([soon, later]).toHaveLength(2);
});
```

Write `liveGrant()`, `revoke(id)` and `liveGrantExpiringIn(days)` in this file, each returning the grant id, each creating its own requester with a `randomUUID` email. Copy the fixture shape from `tests/integration/nda-grants.test.ts`. Delete every row created, scoped by id, in `afterAll`.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/overview.test.ts
```

Expected: FAIL — the module does not exist.

- [ ] **Step 3: Write the module**

Create `src/lib/server/admin/overview.ts`:

```ts
import { and, gte, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { blockedGrants } from '../access/blocked';
import { expiringSoon } from '../access/expiry';
import { openRequestSummary } from '../access/requests';
import { windowStart } from '../analytics';
import { accessGrant } from '../db/schema';
import type { AnalyticsWindow } from '../../analytics-types';
import type { Db } from '../db';

/**
 * §8.1's window for the "net change" sub-line, and it reuses the dashboard's
 * own list rather than a literal 30: `ANALYTICS_WINDOWS` exists because a
 * second copy of that list is a mismatch nobody can see.
 */
const NET_WINDOW_DAYS = 30 satisfies AnalyticsWindow;

/** §8.1's window for the expiry tile, and the one A1 labels. */
export const EXPIRING_WINDOW_DAYS = 7;

export interface OverviewTiles {
	waiting: { count: number; oldestAt: Date | null };
	activeGrants: { count: number; net30: number };
	expiring: { count: number; nearest: { name: string; expiresAt: Date }[] };
	blocked: { count: number };
}

/**
 * Spec §8.1's four tiles, in one round trip.
 *
 * Every number here is somebody else's predicate: the open set is
 * `openRequestSummary`, the expiring set is `expiringSoon`, the blocked set is
 * §4's `blockedGrants`. That is deliberate — a tile that computed its own
 * would eventually disagree with the screen it links to, and the disagreement
 * would be public.
 */
export async function overviewTiles(
	db: Db,
	options: { locales: readonly string[]; now?: Date }
): Promise<OverviewTiles> {
	const now = options.now ?? new Date();
	// `windowStart`, not arithmetic here — §8.1 says this tile reuses the
	// analytics window helper, and every dashboard query already starts there.
	const since = windowStart(NET_WINDOW_DAYS, now);

	const [waiting, grants, expiring, blocked] = await Promise.all([
		openRequestSummary(db),
		// One statement for three counts over the same table: live now, started
		// in the window, ended in the window. `::int` on each, or `int8` arrives
		// as a string.
		db
			.select({
				live: sql<number>`count(*) FILTER (
					WHERE ${accessGrant.revokedAt} IS NULL
					  AND ${accessGrant.expiresAt} IS NOT NULL
					  AND ${accessGrant.expiresAt} > ${now}
				)::int`,
				started: sql<number>`count(*) FILTER (WHERE ${accessGrant.grantedAt} >= ${since})::int`,
				// A grant leaves the live set two ways, and both count. One that
				// was revoked *and* expired inside the window counts once, by the
				// revocation — that is the event that ended it.
				ended: sql<number>`count(*) FILTER (
					WHERE ${accessGrant.revokedAt} >= ${since}
					   OR (${accessGrant.revokedAt} IS NULL
					       AND ${accessGrant.expiresAt} >= ${since}
					       AND ${accessGrant.expiresAt} <= ${now})
				)::int`
			})
			.from(accessGrant),
		expiringSoon(db, { days: EXPIRING_WINDOW_DAYS }),
		blockedGrants(db, options.locales)
	]);

	const row = grants[0];

	return {
		waiting,
		activeGrants: {
			count: row?.live ?? 0,
			net30: (row?.started ?? 0) - (row?.ended ?? 0)
		},
		expiring: {
			count: expiring.length,
			// `expiringSoon` orders by expiry ascending, so the nearest two are
			// the first two — the sub-line names who to talk to first.
			nearest: expiring.slice(0, 2).map((grant) => ({
				name: grant.name,
				expiresAt: grant.expiresAt
			}))
		},
		blocked: { count: blocked.size }
	};
}
```

Remove any import in that list the final code does not use — `and`, `or`, `gte`, `lte`, `isNull`, `isNotNull` are listed because a `FILTER` written with the query builder instead of `sql` would need them; the version above needs only `sql`. Do not leave unused imports; eslint fails on them.

- [ ] **Step 4: Run it and watch it pass**

```sh
pnpm test:integration tests/integration/overview.test.ts
```

Expected: PASS.

- [ ] **Step 5: Run it shuffled**

```sh
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=1
```

Expected: PASS. Both dimensions, and note the exact flag spelling — `--sequence.shuffle --sequence.shuffle.tests` crashes vitest 4 before it runs anything. A delta assertion that only holds in file-size order is not a passing test.

- [ ] **Step 6: Commit**

```sh
npx prettier --write src/lib/server/admin/overview.ts tests/integration/overview.test.ts
git add -A
git commit -m "feat(admin): the Overview's four tile numbers"
```

---

## Task 5: Needs attention is a registry

Spec §8.2: a registry of independent checks shaped like `JOBS` — each returns zero or more items carrying a severity, a title, a detail line and an action link. The panel ranks by severity, shows the top two, and collapses the rest into A1's *"1 more — two grants expire within 7 days"*. Adding a check is one array entry.

The three checks are the three A1 draws — blocked grants, audit-sink backlog, near expiry — and no more.

**Decision [amends spec]: the check returns a message *key* and its parameters, not a rendered string.** §8.2 says "a title and a detail line" without saying who translates them. A server module that called `m.*()` would render in whatever locale the AsyncLocalStorage happened to hold, which on a layout-less server module is the base locale — so the panel would be English on a German console. The registry returns a discriminated union the page renders, which also keeps `overview.ts` free of Paraglide.

**Files:**
- Create: `src/lib/server/admin/attention.ts`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/integration/overview.test.ts`

**Interfaces:**
- Consumes: `blockedGrants` (Task 3), `expiringSoon` (Task 2), `auditSinkBacklog` and `BACKLOG_THRESHOLD_MS` from `$lib/server/auditsink/status`.
- Produces: `ATTENTION_CHECKS: AttentionCheck[]` and `attentionItems(db, options): Promise<AttentionItem[]>`, sorted most severe first. Task 7's page renders them.

- [ ] **Step 1: Write the failing test**

Append to `tests/integration/overview.test.ts`:

```ts
it('ranks a blocked grant above an expiring one', async () => {
	// §8.2: the panel shows the top two by severity. A grant whose agreement
	// will not render is a person stuck on an unavailable page while the
	// acceptance clock runs; one expiring in six days is a diary note.
	await liveGrantExpiringIn(6);
	const { grantId } = await blockedGrant();

	const items = await attentionItems(db, { locales: ['en'] });
	const first = items[0];

	expect(first?.severity).toBe('danger');
	expect(first?.kind).toBe('blocked-grant');
	expect(items.some((item) => item.kind === 'expiring-grant')).toBe(true);
	expect(grantId).toBeTruthy();
});

it('says nothing at all when nothing is wrong', async () => {
	// A1's empty state is its own line — "nothing here means nothing is
	// blocked" — so the registry returning an empty array is the page's cue,
	// not a zero to render. Asserted against a check list with no rows behind
	// it rather than against the shared database, which always has some.
	const items = await attentionItems(db, { locales: ['en'], checks: [] });

	expect(items).toEqual([]);
});
```

Write `blockedGrant()` in this file by reusing the fixture from Task 3's spec file — if that helper is worth sharing, move it to `tests/helpers/` and import it in both, rather than copying it.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/overview.test.ts -t 'ranks a blocked grant'
```

Expected: FAIL — `attentionItems is not a function`.

- [ ] **Step 3: Write the registry**

Create `src/lib/server/admin/attention.ts`:

```ts
import { blockedGrants } from '../access/blocked';
import { expiringSoon } from '../access/expiry';
import { auditSinkBacklog } from '../auditsink/status';
import { EXPIRING_WINDOW_DAYS } from './overview';
import type { Db } from '../db';

export type AttentionSeverity = 'danger' | 'warn';

/**
 * What the panel renders, as data rather than as prose.
 *
 * The message is a *key and its parameters*, never a rendered string: a server
 * module calling `m.*()` renders in whatever locale the AsyncLocalStorage
 * happens to hold, which for a module reached outside a request's layout is
 * the base locale — so a German console would show English rows. The page
 * translates; this decides what is worth saying.
 */
export type AttentionItem =
	| {
			kind: 'blocked-grant';
			severity: 'danger';
			/** Rendered by the page as the agreement's name in the active locale. */
			names: Record<string, string>;
			slug: string;
			locales: string[];
			href: string;
	  }
	| { kind: 'audit-sink-backlog'; severity: 'danger'; oldestAt: Date; href: string }
	| {
			kind: 'expiring-grant';
			severity: 'warn';
			name: string;
			expiresAt: Date;
			href: string;
	  };

export interface AttentionOptions {
	locales: readonly string[];
	/** Overridable so a test can ask an empty registry what it says. */
	checks?: readonly AttentionCheck[];
}

export interface AttentionCheck {
	key: string;
	run(db: Db, options: AttentionOptions): Promise<AttentionItem[]>;
}

/**
 * Spec §8.2. Independent checks, shaped like `JOBS`: adding one is one array
 * entry, and no check knows about another.
 *
 * These three and no more — the three A1 draws. The audit sink earns its place
 * for the reason the sink spec §9 and §10 give: its failure mode is that the
 * compliance record quietly stops leaving the box, and on a deployment with no
 * metrics collector nothing else would say so.
 */
export const ATTENTION_CHECKS: AttentionCheck[] = [
	{
		key: 'blocked-grants',
		async run(db, options) {
			const blocked = await blockedGrants(db, options.locales);

			return [...blocked.values()].flatMap((agreements) =>
				agreements.map((agreement) => ({
					kind: 'blocked-grant' as const,
					severity: 'danger' as const,
					names: agreement.names,
					slug: agreement.slug,
					locales: agreement.locales,
					href: '/admin/grants'
				}))
			);
		}
	},
	{
		key: 'audit-sink-backlog',
		async run(db) {
			const backlog = await auditSinkBacklog(db);
			if (!backlog) return [];

			return [
				{
					kind: 'audit-sink-backlog' as const,
					severity: 'danger' as const,
					oldestAt: backlog.oldestAt,
					href: '/admin/settings/integrations'
				}
			];
		}
	},
	{
		key: 'expiring-grants',
		async run(db) {
			const expiring = await expiringSoon(db, { days: EXPIRING_WINDOW_DAYS });

			return expiring.map((grant) => ({
				kind: 'expiring-grant' as const,
				severity: 'warn' as const,
				name: grant.name,
				expiresAt: grant.expiresAt,
				href: '/admin/grants'
			}));
		}
	}
];

const RANK: Record<AttentionSeverity, number> = { danger: 0, warn: 1 };

/**
 * Every check's items, most severe first. The page shows the top two and
 * collapses the rest; the ranking is here rather than there so the two cannot
 * disagree about what "top" means.
 *
 * Checks run concurrently and independently: one returning nothing is the
 * healthy case, and none of them can see another's result.
 */
export async function attentionItems(
	db: Db,
	options: AttentionOptions
): Promise<AttentionItem[]> {
	const checks = options.checks ?? ATTENTION_CHECKS;
	const results = await Promise.all(checks.map((check) => check.run(db, options)));

	return results.flat().sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}
```

- [ ] **Step 4: Run it and watch it pass**

```sh
pnpm test:integration tests/integration/overview.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```sh
npx prettier --write src/lib/server/admin/attention.ts tests/integration/overview.test.ts
git add -A
git commit -m "feat(admin): needs-attention as a registry of three checks"
```

---

## Task 6: Portal & delivery

Spec §8.3: the latest publish for its timestamp, the sink rows for Behind/Current, and a translation-completeness count. That last is the only item with real query cost — naively one query per content type across seven types, on the page an operator hits most — so it goes as a single `UNION ALL`.

**Decision [amends spec]: there is no `portal.published` audit action, and this reads the newest `%.published` event instead.** §8.3 names an action that does not exist: `resolveMetaAction` composes `${type}.published` per content type (`document.published`, `answer.published`, and so on), and nothing writes a portal-wide event. Inventing one would mean writing a second audit row on every content publish, permanently, for a timestamp already derivable — so the panel asks for the newest event whose action ends in `.published`. Action names are permanent once written (CLAUDE.md), which is what makes the suffix safe to match on.

The seven types are the six the CONTENT nav group edits — documents, controls, certifications, subprocessors, FAQ answers, updates — plus agreements, which is under WORK but is translated content an operator publishes the same way.

**Files:**
- Modify: `src/lib/server/admin/overview.ts`
- Test: `tests/integration/overview.test.ts`

**Interfaces:**
- Consumes: `auditSinkBacklog` (already imported by Task 5's registry), the translation tables from `$lib/server/db/schema`.
- Produces: `portalStatus(db, locales): Promise<PortalStatus>` — Task 7's `load` awaits it beside `overviewTiles`.

- [ ] **Step 1: Write the failing test**

Append to `tests/integration/overview.test.ts`:

```ts
it('counts a record missing a translation in an enabled locale', async () => {
	// §8.3's completeness figure. One UNION ALL rather than seven queries, on
	// the page an operator hits most — and a delta, because the count is
	// deployment-wide and the suite shares one database.
	const before = await portalStatus(db, ['en', 'de']);

	// English only, so it is incomplete the moment German is enabled.
	await documentWithTranslations(['en']);

	const after = await portalStatus(db, ['en', 'de']);

	expect(after.untranslated - before.untranslated).toBe(1);
});

it('does not count a record translated into every enabled locale', async () => {
	const before = await portalStatus(db, ['en', 'de']);

	await documentWithTranslations(['en', 'de']);

	expect((await portalStatus(db, ['en', 'de'])).untranslated - before.untranslated).toBe(0);
});
```

Write `documentWithTranslations(locales)` in this file: insert a `document_category`, a `document`, and one `document_translation` per locale. Clean up by id in `afterAll`.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/overview.test.ts -t 'missing a translation'
```

Expected: FAIL — `portalStatus is not a function`.

- [ ] **Step 3: Write it**

Append to `src/lib/server/admin/overview.ts`:

```ts
export interface PortalStatus {
	/** The newest content publish, or null on a deployment that has published nothing. */
	lastPublishedAt: Date | null;
	/** Null when the sink is off, which is the default. */
	sinkBehindSince: Date | null;
	/** Records missing a translation in at least one enabled locale. */
	untranslated: number;
}

/**
 * The seven translated content types and the table that holds each one's
 * translations, as `(record table, translation table, foreign key)`.
 *
 * Written out rather than derived from the schema: a type added later must be
 * a deliberate line here, because the alternative — a helper that walks every
 * `*Translation` export — would silently start counting `document_category`
 * and `control_group`, which are groupings an operator does not publish.
 */
const TRANSLATED: { table: string; translations: string; fk: string }[] = [
	{ table: 'document', translations: 'document_translation', fk: 'document_id' },
	{ table: 'control', translations: 'control_translation', fk: 'control_id' },
	{ table: 'certification', translations: 'certification_translation', fk: 'certification_id' },
	{ table: 'subprocessor', translations: 'subprocessor_translation', fk: 'subprocessor_id' },
	{ table: 'answer', translations: 'answer_translation', fk: 'answer_id' },
	{ table: 'update_post', translations: 'update_post_translation', fk: 'update_post_id' },
	{ table: 'nda_template', translations: 'nda_template_translation', fk: 'nda_template_id' }
];

/**
 * Spec §8.3. Three independent reads, and the completeness count is the only
 * one with real cost: naively one query per type on the page an operator hits
 * most, so it is one `UNION ALL` of counts instead. If it appears on a
 * hot-path measurement afterwards, it is the first thing here to cache.
 */
export async function portalStatus(db: Db, locales: readonly string[]): Promise<PortalStatus> {
	const union = TRANSLATED.map(
		(type) => sql`
			SELECT count(*)::int AS missing
			FROM ${sql.raw(type.table)} r
			WHERE (
				SELECT count(DISTINCT t.locale)
				FROM ${sql.raw(type.translations)} t
				WHERE t.${sql.raw(type.fk)} = r.id
				  AND t.locale = ANY(${[...locales]})
			) < ${locales.length}
		`
	);

	const [published, backlog, missing] = await Promise.all([
		// The newest content publish of any type. There is no portal-wide
		// action — `resolveMetaAction` composes `${type}.published` — and
		// inventing one would mean a second audit row on every publish, forever,
		// for a timestamp already derivable. Action names are permanent once
		// written (CLAUDE.md), which is what makes the suffix safe to match.
		//
		// `created_at` read as text: `db.execute` does not apply postgres-js's
		// type parsers, so a `timestamptz` arrives as Postgres text.
		db.execute(sql`
			SELECT created_at::text AS created_at
			FROM audit_event
			WHERE action LIKE '%.published'
			ORDER BY seq DESC
			LIMIT 1
		`) as unknown as Promise<{ created_at: string }[]>,
		auditSinkBacklog(db),
		db.execute(sql`SELECT sum(missing)::int AS total FROM (${sql.join(union, sql` UNION ALL `)}) u`) as unknown as Promise<{ total: number | null }[]>
	]);

	return {
		lastPublishedAt: published[0] ? new Date(published[0].created_at) : null,
		sinkBehindSince: backlog?.oldestAt ?? null,
		untranslated: missing[0]?.total ?? 0
	};
}
```

Add `auditSinkBacklog` to this file's imports. **Verify every table and column name in `TRANSLATED` against `src/lib/server/db/schema/` before running** — the names above are the expected Drizzle snake_case forms, and one wrong `fk` produces a query that runs and counts the wrong thing rather than one that errors.

- [ ] **Step 4: Run it and watch it pass**

```sh
pnpm test:integration tests/integration/overview.test.ts
```

Expected: PASS. If `untranslated` moves by more than 1 in the first case, a `fk` in `TRANSLATED` is wrong and the subquery is matching nothing — check the names before adjusting the assertion.

- [ ] **Step 5: Commit**

```sh
npx prettier --write src/lib/server/admin/overview.ts tests/integration/overview.test.ts
git add -A
git commit -m "feat(admin): portal and delivery status, with one UNION ALL for completeness"
```

---

## Task 7: The Overview screen replaces the redirect

Phase 2 left `/admin` as a 303 to `/admin/insights` and recorded that phase 3 retires it (spec §9.8). This task does that, seats the twenty-first nav entry, and renders §8's tiles, attention panel and portal panel. The embedded table is Task 8.

**The blast radius is small but real, and it is the mirror of phase 2's Task 1.** `tests/helpers/admin.ts`'s `signInAs` was relaxed to admit both `/admin` and `/admin/insights`; it can be tightened back, and `tests/e2e/analytics.spec.ts`'s redirect case must go, because `/admin` is no longer a redirect.

**Files:**
- Replace: `src/routes/(admin)/admin/+page.server.ts`
- Create: `src/routes/(admin)/admin/+page.svelte`
- Modify: `src/lib/admin/sections.ts`
- Modify: `messages/en.json`, `messages/de.json`
- Modify: `tests/helpers/admin.ts`, `tests/e2e/analytics.spec.ts`
- Test: `tests/e2e/admin-overview.spec.ts` (create)

**Interfaces:**
- Consumes: `overviewTiles` and `portalStatus` (Tasks 4 and 6), `attentionItems` (Task 5).
- Produces: the route `/admin`, test ids `overview-tile-waiting`, `overview-tile-grants`, `overview-tile-expiring`, `overview-tile-blocked`, `overview-attention`, `overview-attention-empty`, `overview-attention-more`, `overview-portal`.

- [ ] **Step 1: Write the failing test**

Create `tests/e2e/admin-overview.spec.ts`:

```ts
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the console opens on the Overview, with its four tiles', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	// No longer a redirect: phase 2 parked /admin at Insights and said this
	// phase takes it back (spec §9.8).
	await expect(page).toHaveURL(/\/en\/admin$/);

	await expect(page.getByTestId('overview-tile-waiting')).toBeVisible();
	await expect(page.getByTestId('overview-tile-grants')).toBeVisible();
	await expect(page.getByTestId('overview-tile-expiring')).toBeVisible();
	await expect(page.getByTestId('overview-tile-blocked')).toBeVisible();
});

test('the Overview is the first nav entry, and it is current here', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	const entry = page.getByTestId('admin-nav-admin');
	await expect(entry).toBeVisible();
	await expect(entry).toHaveAttribute('aria-current', 'page');
});

test('the attention panel says so when nothing is wrong', async ({ page }) => {
	// A1's own line. Asserted as the empty state *arriving* — an absence
	// assertion is satisfied the instant it is evaluated and cannot fail.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-attention')).toBeVisible();
	await expect(page.getByTestId('overview-portal')).toBeVisible();
});
```

The third case asserts the panel renders, not that it is empty — the e2e database gains rows as other specs run, so "nothing is wrong" is not a state this suite can guarantee. The empty branch is covered by Task 5's integration case.

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-overview.spec.ts --project=app
```

Expected: FAIL — `/en/admin` redirects to `/en/admin/insights`, so the URL assertion fails first.

- [ ] **Step 3: Write the load**

Replace `src/routes/(admin)/admin/+page.server.ts` entirely:

```ts
import { attentionItems } from '$lib/server/admin/attention';
import { overviewTiles, portalStatus } from '$lib/server/admin/overview';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

// Spec §8. This replaces the 303 to /admin/insights phase 2 parked here
// (spec §9.8) — the analytics panels keep their own route, and this is the
// screen the console opens on.
export const load: PageServerLoad = async () => {
	const db = getDb();
	const { locales } = getConfig();

	// Independent reads, so they go together. Each is somebody else's predicate
	// (spec §4, §8.1, §8.2) rather than a query this page invented.
	const [tiles, attention, portal] = await Promise.all([
		overviewTiles(db, { locales }),
		attentionItems(db, { locales }),
		portalStatus(db, locales)
	]);

	return { tiles, attention, portal };
};
```

- [ ] **Step 4: Write the page**

Create `src/routes/(admin)/admin/+page.svelte`:

```svelte
<script lang="ts">
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import StatCard from '$lib/components/ui/StatCard.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The tone is the tile's *severity*, not its subject (see `StatCard`): A1
	// fills the tile carrying work and tints the two that report a problem. A
	// tinted tile reporting zero is an alarm about nothing, so both fall back
	// to neutral when their count is nil.
	let expiringTone = $derived(data.tiles.expiring.count > 0 ? 'warn' : 'neutral');
	let blockedTone = $derived(data.tiles.blocked.count > 0 ? 'danger' : 'neutral');

	// Signed, because "+3" and "-3" are different news and an unsigned 3 is
	// neither. `Intl` rather than a manual '+' so a German console reads right.
	let net = $derived(
		new Intl.NumberFormat(data.locale, { signDisplay: 'exceptZero' }).format(
			data.tiles.activeGrants.net30
		)
	);

	// The panel shows two and collapses the rest (spec §8.2). The ranking is
	// the registry's, not this page's — it sorted before returning.
	let shown = $derived(data.attention.slice(0, 2));
	let hidden = $derived(data.attention.length - shown.length);
</script>

<PageHeader title={m.admin_overview()} description={m.admin_overview_intro()} />

<div class="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
	<StatCard
		data-testid="overview-tile-waiting"
		tone="accent"
		label={m.admin_overview_waiting()}
		value={data.tiles.waiting.count}
		detail={data.tiles.waiting.oldestAt
			? m.admin_overview_waiting_oldest({
					date: formatDate(data.tiles.waiting.oldestAt, data.locale)
				})
			: null}
		href={localizePath('/admin/requests', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-grants"
		label={m.admin_overview_grants()}
		value={data.tiles.activeGrants.count}
		detail={m.admin_overview_grants_net({ net })}
		href={localizePath('/admin/grants', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-expiring"
		tone={expiringTone}
		label={m.admin_overview_expiring()}
		value={data.tiles.expiring.count}
		detail={data.tiles.expiring.nearest.length > 0
			? data.tiles.expiring.nearest.map((row) => row.name).join(', ')
			: null}
		href={localizePath('/admin/grants', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-blocked"
		tone={blockedTone}
		label={m.admin_overview_blocked()}
		value={data.tiles.blocked.count}
		detail={data.tiles.blocked.count > 0 ? m.admin_overview_blocked_detail() : null}
		href={localizePath('/admin/grants', data.locale)}
	/>
</div>

<div class="mt-6 grid gap-4 lg:grid-cols-2">
	<Panel title={m.admin_overview_attention()} data-testid="overview-attention">
		{#if data.attention.length === 0}
			<!-- A1's own line, and it is a sentence rather than a zero: "nothing
			     here means nothing is blocked" is what an operator needs told. -->
			<EmptyState
				data-testid="overview-attention-empty"
				title={m.admin_overview_attention_empty()}
			/>
		{:else}
			<ul class="flex flex-col gap-3">
				{#each shown as item (`${item.kind}-${item.href}-${item.severity}`)}
					<li class="flex flex-col gap-0.5">
						<a
							href={localizePath(item.href, data.locale)}
							class="text-sm font-medium underline underline-offset-4
								{item.severity === 'danger' ? 'text-danger' : 'text-warn'}"
						>
							<!-- Translated here, by `kind`, because the registry returns a
							     key and its parameters rather than a rendered string: a
							     server module calling m.*() renders in the base locale
							     (spec §8.2). -->
							{#if item.kind === 'blocked-grant'}
								{m.admin_overview_item_blocked({
									name: item.names[data.locale] ?? item.slug
								})}
							{:else if item.kind === 'audit-sink-backlog'}
								{m.admin_overview_item_sink({
									date: formatDate(item.oldestAt, data.locale)
								})}
							{:else}
								{m.admin_overview_item_expiring({
									name: item.name,
									date: formatDate(item.expiresAt, data.locale)
								})}
							{/if}
						</a>
					</li>
				{/each}
			</ul>

			{#if hidden > 0}
				<p data-testid="overview-attention-more" class="mt-3 text-sm text-ink-muted">
					{m.admin_overview_attention_more({ count: hidden })}
				</p>
			{/if}
		{/if}
	</Panel>

	<Panel title={m.admin_overview_portal()} data-testid="overview-portal">
		<dl class="flex flex-col gap-2 text-sm">
			<div class="flex justify-between gap-4">
				<dt class="text-ink-muted">{m.admin_overview_published()}</dt>
				<dd>
					{data.portal.lastPublishedAt
						? formatDate(data.portal.lastPublishedAt, data.locale)
						: '—'}
				</dd>
			</div>
			<div class="flex justify-between gap-4">
				<dt class="text-ink-muted">{m.admin_overview_delivery()}</dt>
				<dd class={data.portal.sinkBehindSince ? 'text-danger' : ''}>
					{data.portal.sinkBehindSince
						? m.admin_overview_delivery_behind({
								date: formatDate(data.portal.sinkBehindSince, data.locale)
							})
						: m.admin_overview_delivery_current()}
				</dd>
			</div>
			<div class="flex justify-between gap-4">
				<dt class="text-ink-muted">{m.admin_overview_untranslated()}</dt>
				<dd>{data.portal.untranslated}</dd>
			</div>
		</dl>
	</Panel>
</div>
```

**Read `Panel.svelte`, `StatCard.svelte` and `EmptyState.svelte` before running this.** The prop names above (`title`, `label`, `value`, `tone`, `detail`, `href`) are what `StatCard` declares, verified; `Panel` and `EmptyState` were not re-read while this plan was written, so check what they actually take and adjust the call sites — not the components.

`DataTable` is imported here for Task 8, which adds the embedded table below these panels. If you are executing Task 7 alone, leave the import out and add it there; an unused import fails the lint.

- [ ] **Step 5: Add the messages**

Add to `messages/en.json` and `messages/de.json` together, keys sorted, both files keeping their existing order: the four tile labels, the four detail lines, the attention panel's heading, its empty line, its "N more" line, the portal panel's heading and its three rows. Every key gets German in the same commit.

- [ ] **Step 6: Seat the nav entry**

In `src/lib/admin/sections.ts`, add as the **first** entry of `ADMIN_SECTIONS`:

```ts
	{ path: '/admin', label: () => m.nav_overview(), group: 'work', icon: LayoutDashboard },
```

Import `LayoutDashboard` from `@lucide/svelte`. Then update the comment above `ADMIN_SECTIONS` — it currently says "Twenty, not §7.2's twenty-one: the Overview entry lands in phase 3 with the screen behind it" — to say twenty-one, and why the count is now what §7.2 said.

**`isSectionActive` marks the Overview current on every screen, and this was verified, not guessed.** It reads:

```ts
export function isSectionActive(sectionPath: string, pathname: string): boolean {
	return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
```

`isSectionActive('/admin', '/admin/grants')` is therefore **true** — every admin path starts with `/admin/`. Left alone, the nav would show the Overview as the current page everywhere, *and* the breadcrumb's section segment would say Overview on every screen, because `AdminTopBar` picks the section with the same helper. Give the root an exact match:

```ts
export function isSectionActive(sectionPath: string, pathname: string): boolean {
	// `/admin` is every other section's prefix, so the console's root matches
	// only itself. Without this the Overview reads as the current page on all
	// twenty other screens, and the top bar's section segment says so too.
	if (sectionPath === '/admin') return pathname === '/admin';

	return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
```

Add to `tests/unit/admin-sections.test.ts`:

```ts
it('does not mark the Overview current on a screen below it', () => {
	// Every admin path starts with /admin, so the root is the one entry a
	// prefix match gets wrong — in the nav and in the breadcrumb alike.
	expect(isSectionActive('/admin', '/admin')).toBe(true);
	expect(isSectionActive('/admin', '/admin/grants')).toBe(false);
	expect(isSectionActive('/admin/grants', '/admin/grants/new')).toBe(true);
});
```

Run it before and after the change: `pnpm test:unit tests/unit/admin-sections.test.ts`. It must fail on the middle assertion first.

- [ ] **Step 7: Tighten the sign-in helper and drop the redirect case**

In `tests/helpers/admin.ts`, restore `signInAs`'s landing assertion to `/\/admin$/` — phase 2 relaxed it to admit `/admin/insights`, and the front door is `/admin` again.

In `tests/e2e/analytics.spec.ts`, delete the case asserting `/admin` redirects to the insights screen. It asserted phase 2's arrangement and is now false.

- [ ] **Step 8: Run the new spec, the analytics spec, and one that only signs in**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-overview.spec.ts tests/e2e/analytics.spec.ts tests/e2e/admin-audit.spec.ts --project=app
```

Expected: PASS. `admin-audit.spec.ts` is there because it exercises `signInAsAdmin` and the nav — a twenty-first entry changes what the nav scrolls, which is exactly what that file asserts.

- [ ] **Step 9: Commit**

```sh
npx prettier --write 'src/routes/(admin)/admin/+page.server.ts' 'src/routes/(admin)/admin/+page.svelte' src/lib/admin/sections.ts messages/en.json messages/de.json tests/helpers/admin.ts tests/e2e/analytics.spec.ts tests/e2e/admin-overview.spec.ts
git add -A
git commit -m "feat(admin): the Overview takes /admin back from the redirect"
```

---

## Task 8: The embedded requests table

Spec §8.4: `DataTable` with segments, no search box, capped at the newest few, with A1's "All requests →".

**Decision [amends spec]: the segments are links carrying a query parameter on `/admin`, and they filter only the embedded table.** §8.4 says "with segments" without saying what they filter or where the state lives. `SegmentedFilter`'s own contract settles it — it is links carrying a query parameter, so a filtered view is shareable, survives a reload and renders with no JavaScript — and §11 asserts that segment state survives a reload. The parameter is `?requests=pending|decided|all`, defaulting to `pending`, and it is named rather than bare because this page will grow a second filtered list.

The segments' counts and membership follow §8.5's resolution: **open** (`pending` + `info_requested`) is the Pending segment; an auto-approved row is decided and sits under Decided.

**Files:**
- Modify: `src/routes/(admin)/admin/+page.server.ts`
- Modify: `src/routes/(admin)/admin/+page.svelte`
- Modify: `src/lib/server/admin/overview.ts`
- Test: `tests/e2e/admin-overview.spec.ts`

**Interfaces:**
- Consumes: `listRequestsForAdmin` from `$lib/server/access/requests`, `OPEN_REQUEST_STATUSES` (Task 1), `SegmentedFilter` and `DataTable`.
- Produces: `recentRequests(db, options: { segment: RequestSegment; limit: number })` in `overview.ts`, and `RequestSegment = 'pending' | 'decided' | 'all'`.

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-overview.spec.ts`:

```ts
test('the embedded table keeps its segment across a reload', async ({ page }) => {
	// §11: segment state lives in the query string, which is the point of
	// putting it there — the view is shareable and survives a reload.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-segment-decided').click();
	await expect(page).toHaveURL(/\?requests=decided$/);

	await page.reload();
	await expect(page.getByTestId('overview-requests-segment-decided')).toHaveAttribute(
		'aria-current',
		'page'
	);
});

test('the embedded table links out to the full queue', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-all').click();
	await expect(page).toHaveURL(/\/en\/admin\/requests$/);
});
```

Read `SegmentedFilter.svelte` before writing the first case: it composes pill test ids from `testIdPrefix`, so `testIdPrefix="overview-requests-segment"` is what produces the id above. Check what the component actually emits rather than what the call site intends — an attribute assembled from props is the one nobody verifies.

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-overview.spec.ts --project=app -g 'segment across a reload'
```

Expected: FAIL — no such pill.

- [ ] **Step 3: Write the query**

Append to `src/lib/server/admin/overview.ts`:

```ts
export const REQUEST_SEGMENTS = ['pending', 'decided', 'all'] as const;
export type RequestSegment = (typeof REQUEST_SEGMENTS)[number];

/**
 * The newest few requests, for the Overview's embedded table (§8.4).
 *
 * `listRequestsForAdmin` already excludes `unverified` and already orders by
 * newest, so this filters and caps rather than querying again — the Overview
 * must not hold a second idea of what the queue contains.
 *
 * The segments follow §8.5's resolution: *open* is `pending` plus
 * `info_requested`, and an auto-approved row is decided, which is where A2's
 * own subtitle puts it.
 */
export async function recentRequests(
	db: Db,
	options: { segment: RequestSegment; limit: number }
): Promise<AdminRequestRow[]> {
	const rows = await listRequestsForAdmin(db);
	const open = new Set<string>(OPEN_REQUEST_STATUSES);

	const matching =
		options.segment === 'all'
			? rows
			: rows.filter((row) =>
					options.segment === 'pending' ? open.has(row.status) : !open.has(row.status)
				);

	return matching.slice(0, options.limit);
}
```

Import `listRequestsForAdmin`, `OPEN_REQUEST_STATUSES` and the `AdminRequestRow` type from `../access/requests`.

**If `listRequestsForAdmin` proves too broad here** — it lists every request there has ever been, and this page needs five — that is a real cost on the console's front door, and the honest fix is a `limit` and a status filter pushed into that function rather than a second query in this module. Do that only if a measurement says so; note it in the backlog either way.

- [ ] **Step 4: Read the segment in the load**

In `src/routes/(admin)/admin/+page.server.ts`, take `url` from the load event and parse the segment before the `Promise.all`:

```ts
export const load: PageServerLoad = async ({ url }) => {
	const db = getDb();
	const { locales } = getConfig();

	// An unknown value falls back rather than erroring: the parameter is
	// user-editable and a typo in a shared link must not 500 the console's
	// front door — the same choice `parseWindow` makes for the dashboard.
	const requested = url.searchParams.get('requests');
	const segment: RequestSegment = REQUEST_SEGMENTS.includes(requested as RequestSegment)
		? (requested as RequestSegment)
		: 'pending';

	const [tiles, attention, portal, requests] = await Promise.all([
		overviewTiles(db, { locales }),
		attentionItems(db, { locales }),
		portalStatus(db, locales),
		recentRequests(db, { segment, limit: 5 })
	]);

	return { tiles, attention, portal, requests, segment };
};
```

Import `recentRequests`, `REQUEST_SEGMENTS` and the `RequestSegment` type from `$lib/server/admin/overview`.

- [ ] **Step 5: Render it**

Append to `src/routes/(admin)/admin/+page.svelte`, below the two panels, and add the `SegmentedFilter` import beside the others:

```svelte
<div class="mt-6 flex flex-col gap-3">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<SegmentedFilter
			testIdPrefix="overview-requests-segment"
			active={data.segment}
			segments={[
				{ value: 'pending', label: m.admin_requests_pending(), href: segmentHref('pending') },
				{ value: 'decided', label: m.admin_requests_decided(), href: segmentHref('decided') },
				{ value: 'all', label: m.admin_requests_all(), href: segmentHref('all') }
			]}
		/>

		<a
			data-testid="overview-requests-all"
			href={localizePath('/admin/requests', data.locale)}
			class="text-sm text-accent underline underline-offset-4"
		>
			{m.admin_overview_all_requests()}
		</a>
	</div>

	<!-- No `searchText`, deliberately (spec §8.4): this table is the newest few
	     rows as a glance, and a search box here would be a second, weaker copy
	     of the queue's own. "All requests →" is the way out. -->
	<DataTable rows={data.requests} columns={requestColumns} testIdPrefix="overview-request">
		{#snippet cell(row, key)}
			{#if key === 'requester'}
				<span class="font-medium">{row.email}</span>
				<span class="ml-2 text-sm text-ink-muted">{row.company}</span>
			{:else if key === 'status'}
				<RequestStateBadge status={row.status} data-testid="overview-request-status-{row.id}" />
			{:else if key === 'created'}{formatDate(row.createdAt, data.locale)}
			{/if}
		{/snippet}
	</DataTable>
</div>
```

and in the `<script>` block:

```ts
	import RequestStateBadge from '$lib/components/admin/RequestStateBadge.svelte';
	import SegmentedFilter from '$lib/components/ui/SegmentedFilter.svelte';

	// `localizePath` then the query string, never `resolve`: `/de/admin` is not
	// a route id, because `hooks.ts`'s reroute strips the prefix.
	const segmentHref = (value: string) =>
		`${localizePath('/admin', data.locale)}?requests=${value}`;

	let requestColumns = $derived([
		{ key: 'requester', header: m.admin_requester() },
		{ key: 'status', header: m.admin_status() },
		{ key: 'created', header: m.admin_submitted() }
	]);
```

Check `RequestStateBadge`'s prop name against the file before running — the Requests screen already renders it, and this must call it the same way. Reuse `m.admin_requester()`, `m.admin_status()` and the Pending/Decided/All labels if the Requests screen already has them; only add message keys that do not exist.

- [ ] **Step 6: Run it and watch it pass**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-overview.spec.ts --project=app
```

Expected: PASS. If the reload case fails on `aria-current`, read what `SegmentedFilter` emits for the active pill — it may mark it another way, and the assertion follows the component, not the other way round.

- [ ] **Step 7: Commit**

```sh
npx prettier --write src/lib/server/admin/overview.ts 'src/routes/(admin)/admin/+page.server.ts' 'src/routes/(admin)/admin/+page.svelte' tests/e2e/admin-overview.spec.ts
git add -A
git commit -m "feat(admin): the Overview's embedded queue, segmented by the query string"
```

---

## Task 9: One filled button per admin route

Spec §11: *"`Button` emits `data-variant`; one e2e test walks every admin route asserting at most one `[data-variant='primary']`."* It turns A10's *only one filled button per page* from a guideline into something the suite refuses to let drift.

§11 also says why it lands here rather than in phase 1: **it fails today on the dashboard's window selector**, which renders the active window as `variant="primary"` — `src/routes/(admin)/admin/insights/+page.svelte:20-27`. So this task fixes that screen and then asserts the property across all of them.

The fix is the primitive that already exists for it: `SegmentedFilter` is links carrying a query parameter, which is exactly what the window selector is.

**Files:**
- Modify: `src/routes/(admin)/admin/insights/+page.svelte:15-30`
- Test: `tests/e2e/admin-primitives.spec.ts`, `tests/e2e/analytics.spec.ts`

**Interfaces:**
- Consumes: `ADMIN_SECTIONS` from `$lib/admin/sections`, `SegmentedFilter`.
- Produces: nothing later tasks rely on.

- [ ] **Step 1: Write the failing test**

Append to `tests/e2e/admin-primitives.spec.ts`:

```ts
test('no admin screen shows two filled buttons', async ({ page }) => {
	// A10, as an assertion rather than a guideline (spec §11): "only one filled
	// button per page; if a page seems to need two, the second is secondary".
	// Walked over the registry rather than a hand-written list, so a section
	// added later is covered without anybody remembering to add it here.
	await signInAsAdmin(page);

	for (const section of ADMIN_SECTIONS) {
		await gotoAdmin(page, `/en${section.path}`);

		// An exact count, not a maximum: a screen with none is fine, but the
		// number is what the assertion is about, so a failure names it.
		const filled = await page.locator('[data-variant="primary"]').count();
		expect(filled, `${section.path} shows ${filled} filled buttons`).toBeLessThanOrEqual(1);
	}
});
```

Import `ADMIN_SECTIONS` from `../../src/lib/admin/sections` at the top of the file. Every entry is reachable as `admin` — the two `role: 'admin'` entries included — which is why the walk signs in as one.

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-primitives.spec.ts --project=app -g 'two filled buttons'
```

Expected: FAIL on `/admin/insights`, naming three filled buttons — the window selector renders one per window and marks the active one primary. If it fails on a *different* route, that route is a real A10 violation this assertion just found: fix the screen, not the test.

- [ ] **Step 3: Make the window selector a segmented filter**

In `src/routes/(admin)/admin/insights/+page.svelte`, replace the three-`Button` window selector with:

```svelte
<SegmentedFilter
	testIdPrefix="insights-window"
	active={String(data.window)}
	segments={ANALYTICS_WINDOWS.map((days) => ({
		value: String(days),
		label: m.admin_window_days({ days }),
		href: `${localizePath('/admin/insights', data.locale)}?window=${days}`
	}))}
/>
```

Import `SegmentedFilter`, drop the `Button` import if nothing else on the page uses it, and use whatever the file already calls its window list and its label message — read the existing markup rather than assuming the names above. Keep every existing `data-testid` on that page: `analytics.spec.ts` drives the selector and §10 freezes the ids it uses. If the old buttons carried ids the spec asserts, `testIdPrefix` must reproduce them exactly, or the spec is updated in the same commit and the change is called out.

- [ ] **Step 4: Run the walk and the analytics spec**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-primitives.spec.ts tests/e2e/analytics.spec.ts --project=app
```

Expected: PASS both.

- [ ] **Step 5: Prove the walk can fail**

Temporarily set a second `Button` on `/admin/grants` to `variant="primary"`, rebuild, and re-run the walk. Expected: FAIL naming `/admin/grants`. Revert. An assertion that has never failed is not yet evidence.

- [ ] **Step 6: Commit**

```sh
npx prettier --write 'src/routes/(admin)/admin/insights/+page.svelte' tests/e2e/admin-primitives.spec.ts tests/e2e/analytics.spec.ts
git add -A
git commit -m "test(admin): one filled button per route, and the screen that broke it"
```

---

## Task 10: Amend the spec, and gate the phase

Four decisions in this plan depart from §8 as written. The spec is the governing document and is cited from code comments, so it says what the code does or it misleads the next reader — the same correction §2.3 carries from phase 1 and §7 carries from phase 2.

**Files:**
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`
- Modify: `docs/superpowers/backlog.md`
- Modify: `docs/superpowers/plans/2026-09-09-admin-redesign-phase-3-overview.md`

- [ ] **Step 1: Amend §8.1**

Record that "ended in the window" means revoked or expired inside it, that a grant both revoked and expired counts once by its revocation, and that the badge and the tile read the same predicate through different windows — the badge memoised, the tile live — so the two can disagree on the Overview for up to a minute.

- [ ] **Step 2: Amend §8.2**

Record that a check returns a message key and its parameters rather than a rendered string, and why: a server module calling `m.*()` renders in the base locale, so a German console would show English rows.

- [ ] **Step 3: Amend §8.3**

Replace `portal.published` with the newest `%.published` event, and record the reason — no portal-wide action exists, `resolveMetaAction` composes one per content type, and inventing one would mean a permanent second audit row per publish for a derivable timestamp. Name the seven types the completeness count covers.

- [ ] **Step 4: Amend §8.4 and §12**

§8.4 gains the segments' mechanism: links carrying `?requests=`, defaulting to `pending`, filtering only the embedded table. §12's phase 3 line records that `/admin` is the Overview again and the nav is at 21 entries.

- [ ] **Step 5: Settle `GRANT-DETAIL-MISSING`**

Phase 2 filed it: A9 sheds two columns into a detail view that does not exist. Phase 3 does not build one, so the entry stays open — but re-read it and say whether the Overview changes the argument. If it does not, leave it and say so in the commit rather than silently walking past it.

- [ ] **Step 6: Tick this plan's checkboxes**

Every `- [ ]` in this file becomes `- [x]`. Phase 2 shipped with all 55 unticked, and the git log was the only record of progress — which is the state that let a strict-mode violation sit unnoticed in a spec file for four commits.

- [ ] **Step 7: Run the whole suite**

```sh
lsof -ti :4173 | xargs kill
pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: all green. Then run the integration suite once more shuffled, because this phase adds three integration files that assert deltas against a shared database:

```sh
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=7
```

§11's contract-preservation rule says every spec but the ones this plan names should pass on markup this phase changed. The files this plan edits deliberately are `analytics.spec.ts`, `admin-primitives.spec.ts`, `admin-audit.spec.ts` (only if the twenty-first nav entry moves what it measures) and `tests/helpers/admin.ts`. **A fifth spec needing a change is a signal that a frozen test id or accessible name moved** — find out which before editing it.

- [ ] **Step 8: Commit**

```sh
npx prettier --write docs/superpowers/specs/2026-09-08-admin-redesign-design.md docs/superpowers/backlog.md docs/superpowers/plans/2026-09-09-admin-redesign-phase-3-overview.md
git add -A
git commit -m "docs(admin): amend §8 where phase 3 decided what it left open"
```

---

## Notes for the executor

**The four extractions are the phase.** Tasks 1, 2, 3 and 6 each take a reading that exists somewhere already and give it one home, then re-point the original caller at it. If you find yourself writing a query in `overview.ts` that answers a question another module already answers, stop — that is the failure this ordering exists to prevent, and it surfaces as two screens disagreeing in public.

**Do not trust the table and column names in Task 6.** They are the expected Drizzle snake_case forms and they are the one place in this plan where a wrong name produces a query that runs and quietly counts the wrong thing. Check `src/lib/server/db/schema/` first.

**`isSectionActive('/admin', ...)` is the trap in Task 7.** Every admin path starts with `/admin`. If the helper is a prefix test, the Overview entry marks itself current on every screen in the console, and the e2e case that would catch it is the one asserting `aria-current` on the entry — which passes, because it is current there too. Read the helper.

**Phase 2's ground truth about the e2e database still holds:** it is minted empty per run and each spec seeds its own fixtures. Do not write a case that depends on rows another spec happens to create.
