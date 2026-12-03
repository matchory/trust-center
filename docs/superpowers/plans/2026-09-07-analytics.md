# Phase 5a — Analytics and the access report — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn `/admin` from an eight-line stub into a dashboard over the audit log, add a per-company page, and produce a per-company access report an operator can hand to a customer or an auditor.

**Architecture:** One read-only server module (`src/lib/server/analytics/`) whose every dashboard query is a range scan bounded by a time window on `audit_event_at_idx`, plus one all-time query bounded by company domain instead. No migration, no job, no rollup table, and no `count(*)` over `audit_event`. The report is a Markdown document rendered through the existing acceptance-record PDF engine.

**Tech Stack:** SvelteKit (Svelte 5 runes), Drizzle + postgres-js, Vitest (unit + Testcontainers integration), Playwright, pdf-lib via `src/lib/server/pdf/`.

**Spec:** `docs/superpowers/specs/2026-09-07-analytics-design.md`

## Global Constraints

- **Every dashboard query is bounded by a time window, and the bound is not optional.** Windows are `7 | 30 | 90` days, default `30`. There is no all-time option on the dashboard (spec §2).
- **No `count(*)` over `audit_event` anywhere.** That query was removed from the audit-sink panel on 2026-09-07; reintroducing it in a new file undoes that work (spec §2).
- **This subsystem adds no audit events.** It reads. If that changes, the new action name and its `meta` keys must be declared in `src/lib/server/audit/meta-keys.ts` or the freeze drops them (spec §6.1).
- **Do not apply `WITHHELD_META_KEYS` here.** This surface is staff-side and is the reader those fields were preserved for (spec §6.1).
- **Roles:** dashboard and company page are open to `approver` and `admin`; generating the report and exporting CSV are `admin` only, via `requireAdminRole(locals, message)` from `$lib/server/admin/guard` (spec §3, §4, §5).
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, and cite `spec §x.y` where a decision came from one.
- `noUncheckedIndexedAccess` is on: `rows[0]` is `T | undefined`.
- `db.execute` does **not** apply postgres-js type parsers — `int8`/`bigserial` arrive as strings and `timestamptz` as text. Cast to `::int` in the projection, or read as text deliberately.
- Integration tests: scope cleanup to rows the file created. The suite shares one database.
- Do not run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- Before trusting an e2e result as evidence: `lsof -ti :4173 | xargs kill`, because `reuseExistingServer` is true locally and will serve a stale build.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/lib/server/analytics/index.ts` | Create. The five query functions and the window type. Read-only; no writes, no events. |
| `src/lib/server/analytics/report.ts` | Create. Builds the report's Markdown body and renders it through the PDF engine. |
| `src/routes/(admin)/admin/+page.server.ts` | Create. Dashboard load: window parsing, four queries. |
| `src/routes/(admin)/admin/+page.svelte` | Modify. Replace the stub with the four panels. |
| `src/routes/(admin)/admin/companies/[domain]/+page.server.ts` | Create. Company page load. |
| `src/routes/(admin)/admin/companies/[domain]/report/+server.ts` | Create. The report download, `admin` only. A form action cannot return binary. |
| `src/routes/(admin)/admin/companies/[domain]/+page.svelte` | Create. The company page. |
| `src/routes/(admin)/admin/audit/+page.server.ts` | Modify. Export the shared filter parser. |
| `src/routes/(admin)/admin/audit/export/+server.ts` | Create. The CSV download, `admin` only. |
| `src/routes/(admin)/admin/audit/+page.svelte` | Modify. Add the export control. |
| `tests/integration/analytics.test.ts` | Create. Every query, the window boundary, and the erasure test. |
| `tests/unit/analytics-report.test.ts` | Create. The report's Markdown body, including its scope statement. |
| `tests/e2e/analytics.spec.ts` | Create. Dashboard renders for an approver; the report button is admin-only; the report is a PDF naming the company. |
| `messages/{de,en}.json` | Modify. `admin_dashboard_*`, `admin_company_*`, `admin_report_*`, `admin_audit_export`. |

---

## Task 1: The analytics module — downloads, with the window bound

**Files:**

- Create: `src/lib/server/analytics/index.ts`
- Test: `tests/integration/analytics.test.ts`

**Interfaces:**

- Consumes: `createDb`/`Db` from `../db`; `auditEvent`, `document` from `../db/schema`.
- Produces:
  ```ts
  export const ANALYTICS_WINDOWS = [7, 30, 90] as const;
  export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];
  export const DEFAULT_WINDOW: AnalyticsWindow = 30;
  export function windowStart(days: AnalyticsWindow, now?: Date): Date;
  export async function downloads(
  	db: Db,
  	days: AnalyticsWindow
  ): Promise<{ publicCount: number; gatedCount: number; top: { slug: string; count: number }[] }>;
  ```

- [ ] **Step 1: Write the failing test**

In `tests/integration/analytics.test.ts`. Follow `tests/integration/facts.test.ts` for the `beforeAll`/`afterAll` shape: read `process.env.TEST_DATABASE_URL`, `createDb(url)`, and track created ids for scoped cleanup.

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inArray, sql } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, document, documentCategory } from '../../src/lib/server/db/schema';
import { downloads, windowStart } from '../../src/lib/server/analytics';

let db: Db;
let close: () => Promise<void>;
const createdDocumentIds: string[] = [];
const createdCategoryIds: string[] = [];
const marker = randomUUID();

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// audit_event rows cannot be deleted (drizzle/0003-0004 block DELETE), which
	// is why every assertion below counts only rows carrying this file's marker.
	await db.delete(document).where(inArray(document.id, createdDocumentIds));
	await db.delete(documentCategory).where(inArray(documentCategory.id, createdCategoryIds));
	await close();
});

async function seedDocument(slug: string): Promise<string> {
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `analytics-cat-${randomUUID()}`, position: 0 })
		.returning({ id: documentCategory.id });
	createdCategoryIds.push(category!.id);

	const [row] = await db
		.insert(document)
		.values({ slug, categoryId: category!.id, tier: 'public', position: 0 })
		.returning({ id: document.id });
	createdDocumentIds.push(row!.id);
	return row!.id;
}

async function seedDownload(documentId: string, tier: string, at: Date) {
	await db.insert(auditEvent).values({
		at,
		actorType: 'requester',
		action: 'document.downloaded',
		subjectType: 'document_file',
		subjectId: randomUUID(),
		meta: { documentId, tier, watermarked: tier !== 'public', marker }
	});
}

describe('downloads', () => {
	it('splits public from gated and ranks documents, inside the window', async () => {
		const publicDoc = await seedDocument(`analytics-public-${randomUUID()}`);
		const gatedDoc = await seedDocument(`analytics-gated-${randomUUID()}`);
		const inside = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

		await seedDownload(publicDoc, 'public', inside);
		await seedDownload(publicDoc, 'public', inside);
		await seedDownload(gatedDoc, 'request', inside);

		const result = await downloads(db, 30);

		expect(result.publicCount).toBeGreaterThanOrEqual(2);
		expect(result.gatedCount).toBeGreaterThanOrEqual(1);
		const top = result.top.find((entry) => entry.slug.startsWith('analytics-public-'));
		expect(top?.count).toBe(2);
	});

	// The bound is the whole design (spec §2): a scan that is not bounded by the
	// window is one bounded by the deployment's age.
	it('excludes an event one second outside the window', async () => {
		const doc = await seedDocument(`analytics-old-${randomUUID()}`);
		const outside = new Date(windowStart(7).getTime() - 1000);

		await seedDownload(doc, 'public', outside);

		const result = await downloads(db, 7);
		expect(result.top.some((entry) => entry.slug.startsWith('analytics-old-'))).toBe(false);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:integration tests/integration/analytics.test.ts`
Expected: FAIL with `downloads is not a function`.

- [ ] **Step 3: Write minimal implementation**

Create `src/lib/server/analytics/index.ts`:

```ts
import { and, count, desc, eq, gte, sql } from 'drizzle-orm';
import { auditEvent, document } from '../db/schema';
import type { Db } from '../db';

export const ANALYTICS_WINDOWS = [7, 30, 90] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];
export const DEFAULT_WINDOW: AnalyticsWindow = 30;

/**
 * Every dashboard query starts here. `audit_event` is append-only and never
 * pruned, so its size tracks the deployment's age rather than its activity —
 * the only scan affordable forever is one bounded by a range (spec §2).
 */
export function windowStart(days: AnalyticsWindow, now = new Date()): Date {
	return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function downloads(
	db: Db,
	days: AnalyticsWindow
): Promise<{ publicCount: number; gatedCount: number; top: { slug: string; count: number }[] }> {
	const since = windowStart(days);

	// `meta.tier` rather than a join: the event records the tier it served under,
	// and a document's tier can change afterwards. What happened is what the
	// ledger said at the time.
	const [totals] = await db
		.select({
			publicCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' = 'public')::int`,
			gatedCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' <> 'public')::int`
		})
		.from(auditEvent)
		.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since)));

	const top = await db
		.select({
			slug: document.slug,
			count: sql<number>`count(*)::int`
		})
		.from(auditEvent)
		.innerJoin(document, sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`)
		.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since)))
		.groupBy(document.slug)
		.orderBy(desc(sql`count(*)`))
		.limit(10);

	return {
		publicCount: totals?.publicCount ?? 0,
		gatedCount: totals?.gatedCount ?? 0,
		top
	};
}
```

Note the `::int` casts: without them the counts arrive as strings, because `count(*)` is `int8`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:integration tests/integration/analytics.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Prove the window bound is load-bearing**

Temporarily delete `gte(auditEvent.at, since)` from the `top` query and re-run. Expected: the "excludes an event one second outside the window" test FAILS. Restore it. A bound nothing tests is a bound that will be removed by someone tidying up.

- [ ] **Step 6: Commit**

```bash
npx prettier --write src/lib/server/analytics/index.ts tests/integration/analytics.test.ts
git add src/lib/server/analytics/index.ts tests/integration/analytics.test.ts
git commit -m "feat(analytics): downloads, split by tier and bounded by the window"
```

---

## Task 2: The funnel and demand

**Files:**

- Modify: `src/lib/server/analytics/index.ts`
- Test: `tests/integration/analytics.test.ts`

**Interfaces:**

- Consumes: Task 1's `windowStart`, `AnalyticsWindow`.
- Produces:
  ```ts
  export async function funnel(
  	db: Db,
  	days: AnalyticsWindow
  ): Promise<{ submitted: number; verified: number; approved: number; denied: number; granted: number }>;
  export async function demand(
  	db: Db,
  	days: AnalyticsWindow
  ): Promise<{ slug: string; requests: number }[]>;
  ```

- [ ] **Step 1: Write the failing tests**

Append to `tests/integration/analytics.test.ts`. Add `accessRequest`, `accessRequestDocument`, `requester` to the schema import, and track created requester and request ids for cleanup.

```ts
describe('funnel', () => {
	it('counts requests by status inside the window', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');
		await seedRequest(person, 'approved');
		await seedRequest(person, 'denied');

		const result = await funnel(db, 30);

		expect(result.submitted).toBeGreaterThanOrEqual(3);
		expect(result.approved).toBeGreaterThanOrEqual(1);
		expect(result.denied).toBeGreaterThanOrEqual(1);
	});

	// `unverified` is a submission nobody proved control of. Counting it as
	// verified would make the funnel's first drop-off invisible, which is the
	// most interesting number on it.
	it('does not count an unverified request as verified', async () => {
		const person = await seedRequester();
		const before = await funnel(db, 30);

		await seedRequest(person, 'unverified');

		const after = await funnel(db, 30);
		expect(after.submitted).toBe(before.submitted + 1);
		expect(after.verified).toBe(before.verified);
	});
});

describe('demand', () => {
	it('ranks the documents people ask for', async () => {
		const person = await seedRequester();
		const wanted = await seedDocument(`analytics-wanted-${randomUUID()}`);
		const first = await seedRequest(person, 'pending');
		const second = await seedRequest(person, 'pending');

		await db.insert(accessRequestDocument).values([
			{ requestId: first, documentId: wanted },
			{ requestId: second, documentId: wanted }
		]);

		const result = await demand(db, 30);
		const entry = result.find((row) => row.slug.startsWith('analytics-wanted-'));
		expect(entry?.requests).toBe(2);
	});
});
```

Add these helpers next to `seedDocument`:

```ts
async function seedRequester(): Promise<string> {
	const [row] = await db
		.insert(requester)
		.values({
			email: `analytics-${randomUUID()}@acme.example`,
			name: 'A Person',
			company: 'Acme GmbH',
			companyDomain: 'acme.example',
			locale: 'de'
		})
		.returning({ id: requester.id });
	createdRequesterIds.push(row!.id);
	return row!.id;
}

async function seedRequest(requesterId: string, status: string): Promise<string> {
	const [row] = await db
		.insert(accessRequest)
		.values({ requesterId, status })
		.returning({ id: accessRequest.id });
	createdRequestIds.push(row!.id);
	return row!.id;
}
```

Extend `afterAll` — children first: `accessRequestDocument` by request id, then `accessRequest`, then `requester`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test:integration tests/integration/analytics.test.ts`
Expected: FAIL with `funnel is not a function`.

- [ ] **Step 3: Write minimal implementation**

Add to `src/lib/server/analytics/index.ts`:

```ts
/**
 * Read from `access_request.status` and `access_grant`, not by replaying the
 * log: the rows carry the current state directly, and reconstructing it from
 * events would be a second implementation of state the schema already holds
 * (spec §3.2).
 */
export async function funnel(
	db: Db,
	days: AnalyticsWindow
): Promise<{
	submitted: number;
	verified: number;
	approved: number;
	denied: number;
	granted: number;
}> {
	const since = windowStart(days);

	const [requests] = await db
		.select({
			submitted: sql<number>`count(*)::int`,
			// Everything past `unverified` has had its address proven. The first
			// drop-off is the most interesting number on the funnel, so it must not
			// be hidden by counting a submission as a verification.
			verified: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} <> 'unverified')::int`,
			approved: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'approved')::int`,
			denied: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'denied')::int`
		})
		.from(accessRequest)
		.where(gte(accessRequest.createdAt, since));

	const [grants] = await db
		.select({ granted: sql<number>`count(*)::int` })
		.from(accessGrant)
		.where(gte(accessGrant.grantedAt, since));

	return {
		submitted: requests?.submitted ?? 0,
		verified: requests?.verified ?? 0,
		approved: requests?.approved ?? 0,
		denied: requests?.denied ?? 0,
		granted: grants?.granted ?? 0
	};
}

/**
 * What people asked for, which is the honest replacement for view counts: the
 * portal is cached and records no views, so a view metric would be wrong by an
 * unknown factor (spec §1).
 */
export async function demand(
	db: Db,
	days: AnalyticsWindow
): Promise<{ slug: string; requests: number }[]> {
	const since = windowStart(days);

	return db
		.select({ slug: document.slug, requests: sql<number>`count(*)::int` })
		.from(accessRequestDocument)
		.innerJoin(accessRequest, eq(accessRequest.id, accessRequestDocument.requestId))
		.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
		.where(gte(accessRequest.createdAt, since))
		.groupBy(document.slug)
		.orderBy(desc(sql`count(*)`))
		.limit(10);
}
```

Add `accessGrant`, `accessRequest`, `accessRequestDocument` to the schema import.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test:integration tests/integration/analytics.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/lib/server/analytics/index.ts tests/integration/analytics.test.ts
git add src/lib/server/analytics/index.ts tests/integration/analytics.test.ts
git commit -m "feat(analytics): the request funnel, and demand in place of view counts"
```

---

## Task 3: Companies, company detail, and the erasure test

**Files:**

- Modify: `src/lib/server/analytics/index.ts`
- Test: `tests/integration/analytics.test.ts`

**Interfaces:**

- Consumes: Task 1's `windowStart`; `purgeRequester` from `../purge` (test only).
- Produces:
  ```ts
  export type CompanyDetail = {
  	domain: string;
  	requesters: { id: string; name: string; email: string; firstSeenAt: Date }[];
  	grants: { id: string; grantedAt: Date; expiresAt: Date | null; revokedAt: Date | null }[];
  	downloads: { slug: string; at: Date; version: number | null }[];
  };
  ```
  There is deliberately no `attributed` flag. Every row this query can reach is
  attributed by construction — an erased requester's `actor_id` is null, so the
  join finds nothing — and a field that is never false would misdescribe the
  shape. What is unattributed is visible only as the gap between this list and
  the deployment-wide total, which is exactly what the report's scope paragraph
  explains (spec §4.1).
  ```ts
  export async function companies(
  	db: Db,
  	days: AnalyticsWindow
  ): Promise<{ domain: string; requests: number; downloads: number }[]>;
  export async function companyDetail(db: Db, domain: string): Promise<CompanyDetail>;
  ```

- [ ] **Step 1: Write the failing tests, including the erasure case**

```ts
describe('companies', () => {
	it('ranks by activity within the window', async () => {
		const person = await seedRequester();
		await seedRequest(person, 'pending');

		const result = await companies(db, 30);
		const entry = result.find((row) => row.domain === 'acme.example');
		expect(entry?.requests).toBeGreaterThanOrEqual(1);
	});
});

describe('companyDetail', () => {
	it('lists the requesters at a domain', async () => {
		const person = await seedRequester();

		const detail = await companyDetail(db, 'acme.example');
		expect(detail.requesters.some((row) => row.id === person)).toBe(true);
	});

	/**
	 * Spec §4.1, and the test this whole subsystem most needs. Erasure empties
	 * `company_domain` and nulls `actor_id`, so an erased requester leaves the
	 * company entirely while their downloads stay in the ledger unattributed.
	 * The consequence — a global total that does not move and an attributed
	 * total that drops — is what the report has to state in words, and it is a
	 * discrepancy somebody would otherwise "fix".
	 */
	it('drops an erased requester from the company but keeps their downloads in the ledger', async () => {
		const person = await seedRequester();
		const doc = await seedDocument(`analytics-erasure-${randomUUID()}`);
		const staffId = await seedStaff(db);

		await db.insert(auditEvent).values({
			actorType: 'requester',
			actorId: person,
			action: 'document.downloaded',
			subjectType: 'document_file',
			subjectId: randomUUID(),
			meta: { documentId: doc, tier: 'request', watermarked: true, marker }
		});

		const before = await downloads(db, 30);
		expect((await companyDetail(db, 'acme.example')).requesters.some((r) => r.id === person)).toBe(
			true
		);

		await purgeRequester(db, {
			requesterId: person,
			staffUserId: staffId,
			ip: null,
			storage: noStorage
		});

		const after = await downloads(db, 30);
		const detail = await companyDetail(db, 'acme.example');

		// The event survives: it is the compliance record.
		expect(after.gatedCount).toBe(before.gatedCount);
		// The person does not: they no longer match the domain at all.
		expect(detail.requesters.some((row) => row.id === person)).toBe(false);
		// And their download is no longer attributed to the company.
		expect(detail.downloads.some((row) => row.slug.startsWith('analytics-erasure-'))).toBe(false);
	});
});
```

Two imports this test needs, both already in the suite — do not write new ones:

```ts
import { seedStaff } from '../setup/fixtures';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { purgeRequester } from '../../src/lib/server/purge';

// `purgeRequester` deletes the acceptance-record objects a requester owns. This
// requester has none, so the adapter is never asked for anything — the same
// stand-in `purge.test.ts` uses under the name `noStorage`.
const noStorage = createLocalStorage('./data/storage');
```

and the call is `purgeRequester(db, { requesterId: person, staffUserId: staffId, ip: null, storage: noStorage })`, with `const staffId = await seedStaff(db)`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test:integration tests/integration/analytics.test.ts`
Expected: FAIL with `companies is not a function`.

- [ ] **Step 3: Write minimal implementation**

```ts
export async function companies(
	db: Db,
	days: AnalyticsWindow
): Promise<{ domain: string; requests: number; downloads: number }[]> {
	const since = windowStart(days);

	// Attribution runs through `requester`, so an erased requester — whose
	// company_domain is emptied — falls out of every company by construction
	// rather than by a filter somebody has to remember (spec §4.1).
	return db
		.select({
			domain: requester.companyDomain,
			requests: sql<number>`count(DISTINCT ${accessRequest.id})::int`,
			downloads: sql<number>`count(DISTINCT ${auditEvent.id})::int`
		})
		.from(requester)
		.leftJoin(
			accessRequest,
			and(eq(accessRequest.requesterId, requester.id), gte(accessRequest.createdAt, since))
		)
		.leftJoin(
			auditEvent,
			and(
				eq(auditEvent.actorId, sql`${requester.id}::text`),
				eq(auditEvent.action, 'document.downloaded'),
				gte(auditEvent.at, since)
			)
		)
		.where(sql`${requester.companyDomain} <> ''`)
		.groupBy(requester.companyDomain)
		.orderBy(desc(sql`count(DISTINCT ${accessRequest.id}) + count(DISTINCT ${auditEvent.id})`))
		.limit(20);
}

/**
 * The one all-time read, bounded by subject instead of by time: its cost tracks
 * one company's own activity rather than the ledger's age (spec §2).
 */
export async function companyDetail(db: Db, domain: string): Promise<CompanyDetail> {
	const requesters = await db
		.select({
			id: requester.id,
			name: requester.name,
			email: requester.email,
			firstSeenAt: requester.firstSeenAt
		})
		.from(requester)
		.where(and(eq(requester.companyDomain, domain), sql`${domain} <> ''`))
		.orderBy(requester.firstSeenAt);

	const ids = requesters.map((row) => row.id);
	if (ids.length === 0) return { domain, requesters: [], grants: [], downloads: [] };

	const grants = await db
		.select({
			id: accessGrant.id,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			revokedAt: accessGrant.revokedAt
		})
		.from(accessGrant)
		.where(inArray(accessGrant.requesterId, ids))
		.orderBy(desc(accessGrant.grantedAt));

	const rows = await db
		.select({
			slug: document.slug,
			at: auditEvent.at,
			version: sql<number | null>`(${auditEvent.meta}->>'version')::int`
		})
		.from(auditEvent)
		.innerJoin(document, sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`)
		// `actor_id` is text and the ids are uuid strings, so this is a plain
		// inArray — and it is what makes erasure reach this surface for free:
		// a nulled actor_id matches nothing.
		.where(and(eq(auditEvent.action, 'document.downloaded'), inArray(auditEvent.actorId, ids)))
		.orderBy(desc(auditEvent.at));

	return { domain, requesters, grants, downloads: rows };
}
```

Add `inArray` to the drizzle import and `requester` to the schema import.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test:integration tests/integration/analytics.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Run the whole integration suite shuffled**

Run: `pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=3`
Expected: all pass. This file inserts `audit_event` rows it cannot delete, so confirm no other file counts events globally.

- [ ] **Step 6: Commit**

```bash
npx prettier --write src/lib/server/analytics/index.ts tests/integration/analytics.test.ts
git add src/lib/server/analytics/index.ts tests/integration/analytics.test.ts
git commit -m "feat(analytics): per-company activity, and the erasure boundary it inherits"
```

---

## Task 4: The dashboard

**Files:**

- Create: `src/routes/(admin)/admin/+page.server.ts`
- Modify: `src/routes/(admin)/admin/+page.svelte`
- Modify: `messages/de.json`, `messages/en.json`

**Interfaces:**

- Consumes: `downloads`, `funnel`, `demand`, `companies`, `ANALYTICS_WINDOWS`, `DEFAULT_WINDOW`, `AnalyticsWindow` from `$lib/server/analytics`.
- Produces: `data.window`, `data.downloads`, `data.funnel`, `data.demand`, `data.companies` on `/admin`.

- [ ] **Step 1: Add the message keys**

Add to both catalogues (tabs, sorted, `$schema` first — the files are already sorted, so insert in place rather than re-sorting the file):

`admin_dashboard_window_7` / `_30` / `_90`, `admin_dashboard_downloads`, `admin_dashboard_downloads_public`, `admin_dashboard_downloads_gated`, `admin_dashboard_funnel`, `admin_dashboard_funnel_submitted`, `admin_dashboard_funnel_verified`, `admin_dashboard_funnel_approved`, `admin_dashboard_funnel_denied`, `admin_dashboard_funnel_granted`, `admin_dashboard_demand`, `admin_dashboard_companies`, `admin_dashboard_empty`.

English values: "7 days", "30 days", "90 days", "Downloads", "Public", "Gated", "Request funnel", "Submitted", "Verified", "Approved", "Denied", "Granted", "Most requested", "Companies", "Nothing recorded in this window yet."

German: "7 Tage", "30 Tage", "90 Tage", "Downloads", "Öffentlich", "Freigabepflichtig", "Anfrage-Trichter", "Eingereicht", "Bestätigt", "Genehmigt", "Abgelehnt", "Erteilt", "Am häufigsten angefragt", "Unternehmen", "In diesem Zeitraum wurde noch nichts erfasst."

- [ ] **Step 2: Write the load**

```ts
import { companies, demand, downloads, funnel } from '$lib/server/analytics';
import { ANALYTICS_WINDOWS, DEFAULT_WINDOW, type AnalyticsWindow } from '$lib/server/analytics';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

/**
 * A hand-edited window is dropped rather than 400'd — the same choice the audit
 * page makes for its date filters. There is deliberately no all-time option:
 * see spec §2.
 */
function parseWindow(value: string | null): AnalyticsWindow {
	const days = Number(value);
	return (ANALYTICS_WINDOWS as readonly number[]).includes(days)
		? (days as AnalyticsWindow)
		: DEFAULT_WINDOW;
}

export const load: PageServerLoad = async ({ url }) => {
	// Approver and admin both: an approver working the queue is who benefits
	// most from the funnel, and they already see requester identities there
	// (spec §3). The layout's `locals.staff` guard is what keeps strangers out.
	const db = getDb();
	const window = parseWindow(url.searchParams.get('window'));

	const [downloadTotals, funnelTotals, demanded, active] = await Promise.all([
		downloads(db, window),
		funnel(db, window),
		demand(db, window),
		companies(db, window)
	]);

	return { window, downloads: downloadTotals, funnel: funnelTotals, demand: demanded, companies: active };
};
```

- [ ] **Step 3: Replace the stub page**

`src/routes/(admin)/admin/+page.svelte` — keep the existing `PageHeader` with `data.staff.name`, and add four `Panel`s below it. Use the `ui/` primitives (`Panel`, `Badge`, `EmptyState`) and token classes only: `tests/unit/admin-palette.test.ts` fails on a raw palette class such as `bg-emerald-50`. Window switching is three links built with `localizePath`, not `resolve`.

- [ ] **Step 4: Verify it type-checks and renders**

Run: `pnpm check`
Expected: 0 errors. If `data.window` is not found, run `npx svelte-kit sync` — the generated `$types` go stale when a load's return shape changes.

- [ ] **Step 5: Commit**

```bash
npx prettier --write "src/routes/(admin)/admin/+page.server.ts" "src/routes/(admin)/admin/+page.svelte" messages/de.json messages/en.json
git add "src/routes/(admin)/admin" messages
git commit -m "feat(admin): the dashboard replaces the stub at /admin"
```

---

## Task 5: The company page

**Files:**

- Create: `src/routes/(admin)/admin/companies/[domain]/+page.server.ts`
- Create: `src/routes/(admin)/admin/companies/[domain]/+page.svelte`
- Modify: `messages/de.json`, `messages/en.json`

**Interfaces:**

- Consumes: `companyDetail`, `CompanyDetail` from `$lib/server/analytics`.
- Produces: the route `/admin/companies/[domain]`, linked from Task 4's companies panel.

- [ ] **Step 1: Add the message keys**

`admin_company_title`, `admin_company_requesters`, `admin_company_grants`, `admin_company_downloads`, `admin_company_empty`, `admin_company_report`, `admin_company_report_hint`.

English: "Company", "People", "Grants", "Downloads", "Nothing recorded for this company.", "Generate access report", "The report is a PDF you can send to this company or to an auditor. Administrators only."

German: "Unternehmen", "Personen", "Freigaben", "Downloads", "Für dieses Unternehmen wurde nichts erfasst.", "Zugriffsbericht erzeugen", "Der Bericht ist ein PDF, das Sie diesem Unternehmen oder einem Prüfer senden können. Nur für Administratoren."

- [ ] **Step 2: Write the load**

```ts
import { error } from '@sveltejs/kit';
import { companyDetail } from '$lib/server/analytics';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

// A domain is a path segment here, so it is validated rather than trusted: an
// empty one would match the erased requesters whose company_domain is ''.
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!DOMAIN.test(params.domain)) error(404, 'Not found');

	return {
		detail: await companyDetail(getDb(), params.domain.toLowerCase()),
		// The report leaves the building under the organisation's name, so an
		// approver may read this page but not generate one (spec §4).
		canGenerateReport: locals.staff?.role === 'admin'
	};
};
```

The empty-domain guard is not decoration: `company_domain` is `''` for every erased requester, so an unvalidated `/admin/companies/` segment would assemble a page of exactly the people who asked to be forgotten.

- [ ] **Step 3: Write the page**

Three `Panel`s — people, grants, downloads — plus the report button rendered only when `data.canGenerateReport`. Empty state via `EmptyState`. Token classes only.

- [ ] **Step 4: Verify**

Run: `pnpm check` then `pnpm test:unit tests/unit/admin-palette.test.ts`
Expected: 0 errors; palette guard passes with the two new files counted.

- [ ] **Step 5: Commit**

```bash
npx prettier --write "src/routes/(admin)/admin/companies" messages/de.json messages/en.json
git add "src/routes/(admin)/admin/companies" messages
git commit -m "feat(admin): a per-company page, reached from the dashboard"
```

---

## Task 6: The access report

**Files:**

- Create: `src/lib/server/analytics/report.ts`
- Modify: `src/routes/(admin)/admin/companies/[domain]/+page.server.ts`
- Test: `tests/unit/analytics-report.test.ts`

**Interfaces:**

- Consumes: `CompanyDetail` (Task 3); `parseAgreementBody` from `$lib/markdown/subset`; `embedFaces` from `../pdf/fonts`; `layoutAgreement` from `../pdf/layout`; `PDFDocument` from `pdf-lib`.
- Produces:
  ```ts
  export function reportBody(detail: CompanyDetail, generatedAt: Date, baseUrl: string): string;
  export async function renderReport(input: {
  	detail: CompanyDetail;
  	organization: string;
  	generatedAt: Date;
  	baseUrl: string;
  	fontDir: string;
  }): Promise<Uint8Array>;
  ```

- [ ] **Step 1: Write the failing test**

The Markdown body is a pure function, so it is unit-testable with no database and no PDF.

```ts
import { describe, expect, it } from 'vitest';
import { reportBody } from '../../src/lib/server/analytics/report';

const detail = {
	domain: 'acme.example',
	requesters: [
		{ id: 'r1', name: 'A Person', email: 'a@acme.example', firstSeenAt: new Date('2026-01-02') }
	],
	grants: [{ id: 'g1', grantedAt: new Date('2026-01-03'), expiresAt: null, revokedAt: null }],
	downloads: [
		{ slug: 'soc2', at: new Date('2026-01-04'), version: 2, attributed: true }
	]
};

describe('reportBody', () => {
	it('names the company, the people and what they took', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).toContain('acme.example');
		expect(body).toContain('a@acme.example');
		expect(body).toContain('soc2');
	});

	/**
	 * Spec §4.1. Without this sentence a recipient counts rows, finds the
	 * per-person figures do not sum to the total, and concludes the record is
	 * unreliable — when it is behaving exactly as designed.
	 */
	it('states that erasure removes attribution without removing the event', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body.toLowerCase()).toContain('erasure');
		expect(body).toContain('https://trust.example.com');
		expect(body).toContain('2026-02-01');
	});

	// It must not report a count of erased people: that count is itself
	// information about people who asked to be forgotten (spec §4.1).
	it('gives no number for erased requesters', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).not.toMatch(/\d+\s+(erased|purged)/i);
	});

	it('parses as the Markdown subset the PDF engine accepts', async () => {
		const { parseAgreementBody } = await import('../../src/lib/markdown/subset');

		expect(() =>
			parseAgreementBody(reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com'))
		).not.toThrow();
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:unit tests/unit/analytics-report.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

`reportBody` returns Markdown using only the subset the layout engine handles: `heading`, `paragraph`, `list`, `listItem`, `strong`, `emphasis`, `thematicBreak`. No tables — the engine does not lay them out.

The scope paragraph must say, in prose: that the report covers all recorded activity for the domain up to the generation timestamp; that downloads by requesters who have since exercised erasure remain counted in the deployment's totals but are attributed to nobody, so per-person figures do not sum to a global total; and that no count of such requesters is given because that count would itself be information about them.

`renderReport` then mirrors `src/lib/server/nda/record.ts`: `PDFDocument.create()`, `embedFaces(pdf, fontDir)`, `layoutAgreement(pdf, parseAgreementBody(body), faces, { title, lead })`, `pdf.save()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test:unit tests/unit/analytics-report.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Wire the download endpoint**

A form action cannot return a binary body, so this is a `GET` endpoint and the button on the company page is a plain link to it. Create `src/routes/(admin)/admin/companies/[domain]/report/+server.ts`:

```ts
import { error } from '@sveltejs/kit';
import { companyDetail } from '$lib/server/analytics';
import { renderReport } from '$lib/server/analytics/report';
import { requireAdminRole } from '$lib/server/admin/guard';
import { getBranding } from '$lib/server/content/branding';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db/instance';
import type { RequestHandler } from './$types';

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export const GET: RequestHandler = async ({ params, locals }) => {
	// The guard lives here, not on the button. A missing button is an
	// affordance; this is the gate (spec §4).
	requireAdminRole(locals, 'Generating an access report is restricted to administrators.');
	if (!DOMAIN.test(params.domain)) error(404, 'Not found');

	const db = getDb();
	const config = getConfig();
	const domain = params.domain.toLowerCase();
	const generatedAt = new Date();

	const bytes = await renderReport({
		detail: await companyDetail(db, domain),
		organization: (await getBranding(db)).organizationName,
		generatedAt,
		baseUrl: config.baseUrl,
		fontDir: config.ndaFontDir
	});

	const day = generatedAt.toISOString().slice(0, 10);

	return new Response(bytes, {
		headers: {
			'content-type': 'application/pdf',
			'content-disposition': `attachment; filename="access-report-${domain}-${day}.pdf"`,
			// Personal data assembled per request. The admin area is noindex'd by
			// its layout, but a cache directive is what stops an intermediary
			// holding it.
			'cache-control': 'no-store'
		}
	});
};
```

Every identifier above is verified against the tree: `getConfig().ndaFontDir` (`config/parse.ts:127`, from `NDA_FONT_DIR`, default `./assets/fonts`), `getBranding(db).organizationName`, and `requireAdminRole` from `$lib/server/admin/guard`.

- [ ] **Step 6: Commit**

```bash
npx prettier --write src/lib/server/analytics/report.ts tests/unit/analytics-report.test.ts "src/routes/(admin)/admin/companies"
git add src/lib/server/analytics tests/unit/analytics-report.test.ts "src/routes/(admin)/admin/companies"
git commit -m "feat(analytics): the per-company access report, and what it says it cannot show"
```

---

## Task 7: CSV export on the audit page

**Files:**

- Modify: `src/routes/(admin)/admin/audit/+page.server.ts`
- Create: `src/routes/(admin)/admin/audit/export/+server.ts`
- Modify: `src/routes/(admin)/admin/audit/+page.svelte`, `messages/de.json`, `messages/en.json`

- [ ] **Step 1: Write the endpoint**

Reuse the page's existing filter parsing — extract `filterFrom(params: URLSearchParams): AuditFilter` from the current `load` into a module-level function in `+page.server.ts` and export it, so the endpoint and the page cannot disagree about what a filter means.

`requireAdminRole` first, matching the page. Stream CSV with `content-type: text/csv; charset=utf-8` and `content-disposition: attachment; filename="audit-<yyyy-mm-dd>.csv"`. Columns: `seq, at, actor_type, actor_id, action, subject_type, subject_id, ip, ua, meta`. Quote every field and double any embedded quote.

- [ ] **Step 2: Add the message key and the link**

`admin_audit_export`: "Export CSV" / "CSV exportieren". The link carries the current query string so the export matches what is on screen.

- [ ] **Step 3: Verify**

Run: `pnpm check` and `pnpm test:integration tests/integration/audit-query.test.ts`
Expected: 0 errors, existing audit tests still pass.

- [ ] **Step 4: Commit**

```bash
git add "src/routes/(admin)/admin/audit" messages
git commit -m "feat(admin): export the filtered audit log as CSV"
```

---

## Task 8: End-to-end coverage, and the measurement the spec requires

**Files:**

- Create: `tests/e2e/analytics.spec.ts`
- Modify: `docs/superpowers/specs/2026-09-07-analytics-design.md` (§7's measurement)

- [ ] **Step 1: Write the e2e spec**

Three cases. `signInAsApprover(page)` and `signInAsAdmin(page)` both already exist in `tests/helpers/admin.ts` — use them, do not add a helper.

1. The dashboard renders its panels for an **approver**.
2. On `/admin/companies/acme.example` the report link is **absent** for an approver and **present** for an admin.
3. Requesting `/admin/companies/acme.example/report` as an **admin** returns `content-type: application/pdf`; as an **approver** it returns **403** — the gate is the endpoint, so assert the endpoint, not the button.

For case 3, extract the PDF's text with `drawnText` from `tests/helpers/pdf` — the helper `nda-journey.spec.ts` already uses — and assert it contains the domain.

Assert the *presence* of what should appear, never the absence of a success element — `toHaveCount(0)` is satisfied before a response lands and can never fail.

- [ ] **Step 2: Run the e2e spec**

Run: `lsof -ti :4173 | xargs -r kill; pnpm test:e2e tests/e2e/analytics.spec.ts --project=app`
Expected: 3 passed. Kill the stale server first or you may be testing the previous build.

- [ ] **Step 3: Measure, and record it**

Seed a throwaway database with 2,000,000 `audit_event` rows (the audit-sink work did this; copy that approach), then run `EXPLAIN (ANALYZE, BUFFERS)` for each of `downloads`, `funnel`, `demand`, `companies` at a 30-day window, and for `companyDetail` on the busiest company. Record buffers and execution time in spec §7.

**If any dashboard query exceeds 50 ms, stop and report it** — that is the threshold §8 names for revisiting the deferred rollup, and it is a decision, not something to optimise around quietly.

- [ ] **Step 4: Full verification**

Run: `pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e`
Expected: all green.

- [ ] **Step 5: Amend the governing design, which still promises what §1 withdrew**

`docs/superpowers/specs/2026-08-28-trust-center-design.md` §11 Phase 5 still lists "views" and
"most-asked questions". Add a dated amendment in the style §11 Phase 4 already uses — it carries an
**Amended 2026-09-02** block for exactly this situation — recording that views are withdrawn because
the portal is cached and records none, that demand replaces them, and that most-asked questions moved
to Phase 6. Do not delete the original bullets: the amendment convention in this repo is to keep what
was promised and say what happened to it.

- [ ] **Step 6: Close the item**

Update `docs/superpowers/backlog.md`: move Phase 5a out of *Deferred by design* into *Closed*, citing
this plan and the spec. Leave 5b, 6 and 7 where they are, and leave the four-way decomposition note
intact.

- [ ] **Step 7: Commit**

```bash
git add tests/e2e/analytics.spec.ts docs/superpowers
git commit -m "test(analytics): end-to-end coverage, and the measured plans §7 asks for"
```
