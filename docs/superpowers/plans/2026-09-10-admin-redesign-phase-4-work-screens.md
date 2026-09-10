# Admin redesign — Phase 4, the work screens — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the three screens an operator does the work on — the request queue (A2), the request detail (A3) and the grants list (A4, which grows a detail route) — each adopting per-column `ColumnDef`s, server-computed segment pills and the derived readings §4 and §8.5.4 already own.

**Architecture:** The table layer first, then the readings, then the screens. `DataTable` gains two capabilities in one task — a per-column `cell` snippet and a per-column sort — because both are one change to how a column is declared, and every later task consumes them. Then each reading a screen needs is given exactly one home before a screen reads it: the queue's status filter and pill counts push *into* `listRequestsForAdmin` (which closes `OVERVIEW-RECENT-FULL-SCAN` by making the Overview a caller rather than a filter), the rule that decided a request is read from the ledger rather than re-evaluated, and §4's blocked set is finally restricted to *live* grants — which is what §4 always said and the code did not do, and which now drives a badge as well as a tile. The screens land last, in dependency order: the grant detail route before the list that links to it.

**Tech Stack:** SvelteKit (Svelte 5 runes), `@tanstack/svelte-table` 9.2.4, Tailwind v4 (`@theme inline`), `@lucide/svelte`, Drizzle + postgres-js, Vitest (node unit, Testcontainers integration), Playwright.

**Spec:** `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` — §12's phase 4, which is §9.1, §9.2 and §9.3, each adopting §5.2's per-column column defs, plus §5.3, §10 and §11. **Eight decisions in this plan resolve gaps in that spec or correct it rather than following it**, and Task 10 writes them back; each is flagged **[amends spec]** where it appears. Three were settled by the repository owner before the plan was written and are marked **[owner]**.

## Global Constraints

- **Existing `data-testid`s and accessible names are frozen** (spec §10). On the screens this phase rebuilds that means, verbatim: `request-status-{id}`, `request-detail-status`, `request-{id}`, `decision-approve`, `decision-deny`, `decision-request-info`, `decision-tier-{tier}`, `decision-document-{slug}`, `decision-group-{slug}`, `decision-term-days`, `decision-term-hint`, `decision-error`, `requirement-row`, `requirement-waive`, `requirement-reason`, `requirement-no-default`, `grant-{id}`, `grant-state-{id}`, `grant-blocked-{id}`, `grant-revoke-{id}`, `grant-invite`, `audit-search`, `audit-no-matches`, `admin-breadcrumb`, `admin-breadcrumb-record`. New elements get new ids. **An element may move; its id may not change.**
- **A fifth e2e spec needing an edit is a signal that a frozen id moved.** The spec files this plan edits deliberately are `tests/e2e/admin-requests.spec.ts` and the new `tests/e2e/admin-grants.spec.ts`; `tests/e2e/admin-access.spec.ts` and `tests/e2e/admin-primitives.spec.ts` must pass **untouched**.
- **Every new string lands in `messages/en.json` and `messages/de.json` together**, in the same commit, in each file's existing (sorted) order. German is formal (*Sie*), matching every existing entry.
- **Requester personal data never reaches `audit_event.meta` or `subject_id`** (CLAUDE.md, spec §10). This phase writes exactly one new audit event — the CSV export's — and it carries a segment name and a row count.
- **A component may never import a server module.** Shared enums live in `src/lib/admin-types.ts` / `src/lib/access-types.ts` / `src/lib/nda-types.ts`; a page gets its row types from `./$types` (`PageData['requests'][number]`), never from `$lib/server/**`.
- **Build page hrefs with `localizePath()`, never `resolve()`** — `hooks.ts`'s reroute strips the locale prefix, so `/de/admin/grants` is not a route id.
- Conventions: tabs, single quotes, no trailing commas, 100-column print width. Comments explain *why*, citing `spec §x.y` where a decision came from one.
- `noUncheckedIndexedAccess` is on: an indexed read is `T | undefined`. The repo asserts with `!` where a query guarantees the row.
- `db.execute` does **not** apply postgres-js's type parsers (`int8` → string, `timestamptz` → text). Everything this phase adds goes through the query builder, where Dates and `::int` projections behave.
- A uuid route parameter reaching Postgres unvalidated is a cast error and a 500. The new `/admin/grants/[id]` validates with zod, as `?/revoke` already does.
- **Never write a literal U+FEFF.** `eslint`'s `local/no-literal-bom` fails the lint.
- Do **not** run `pnpm format` (rewrites the repo). Use `npx prettier --write <your files>`.
- **Before trusting an e2e result as evidence: `lsof -ti :4173 | xargs kill`.** `reuseExistingServer` is true locally, so a server left listening by an interrupted run serves a stale build and hands back a meaningless pass.
- e2e needs `pnpm dev:up` running, and its deployment has `LOCALES=de,en` (from `.env`, loaded by `--env-file-if-exists`). A fixture agreement therefore needs a body in **both** locales to be renderable.
- There is **no component test harness** — `vitest` runs in a node environment with no DOM. "Write the failing test" means a unit test for plain data, an integration test for anything that queries, and an e2e test for anything that renders.
- **Integration tests share one database** and run with `fileParallelism: false`. Scope every cleanup to rows the file created; assert deltas where a count is deployment-wide.
- Colour reaches a call site through a `--ui-` token or not at all (`tests/unit/admin-palette.test.ts`), `text-ink-faint` never carries information, and no primitive or page may carry an arbitrary font size (`tests/unit/type-scale.test.ts`). Under the retuned ladder `text-xs` means *micro-label*, not "small".

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/lib/admin/table.ts` | Modify. `AdminColumn<Row>` gains `cell` and `sortValue`; `TABLE_FEATURES` gains row sorting; `columnDefsFrom` becomes the (unit-testable) mapping to TanStack column defs. |
| `src/lib/components/admin/DataTable.svelte` | Modify (twice). Task 1: renders a column's own `cell`, falls back to the page-wide `cell` snippet, and turns a sortable column's header into a button with `aria-sort`. Task 8: a `rowClass`, for A4's struck-through revoked row. |
| `tests/unit/admin-table.test.ts` | Create. The column-def mapping: what is sortable, and that a sort value does not switch the search box off. |
| `src/lib/admin-types.ts` | Modify. `parseSegment` → `parseRequestSegment`; adds `GRANT_SEGMENTS`, `parseGrantSegment`, `LIVE_GRANT_STATES`, `matchesGrantSegment`. |
| `src/lib/server/access/requests.ts` | Modify. `ListRequestsOptions` (statuses + limit), `statusesForSegment`, `requestSegmentCounts`. |
| `src/lib/server/admin/overview.ts` | Modify. `recentRequests` asks for its segment and its five rows instead of filtering the whole queue (closes `OVERVIEW-RECENT-FULL-SCAN`). |
| `src/lib/server/access/attribution.ts` | Create. Which rule decided a request, read from the decision's audit event. |
| `src/lib/server/access/blocked.ts` | Modify. §4's reading restricted to **live** grants. |
| `src/lib/server/access/grants.ts` | Modify. `getGrantForAdmin`, for the new detail route. |
| `src/lib/server/csv.ts` | Create (moved from `src/routes/(admin)/admin/audit/export/csv.ts`). One formula-injection-hardened writer, two exports. |
| `src/routes/(admin)/admin/audit/export/+server.ts` | Modify. Imports the writer from its new home. |
| `src/routes/(admin)/admin/requests/+page.server.ts`, `+page.svelte` | Modify. A2: segments with counts, `RequestStateBadge` with `waitingHours`, per-column cells, the rule beneath an auto-decided row. |
| `src/routes/(admin)/admin/requests/export/+server.ts` | Create. §9.1's CSV export. |
| `src/routes/(admin)/admin/requests/[id]/+page.server.ts`, `+page.svelte` | Modify. A3: the right rail, Deny as `danger`, "This requester before". |
| `src/routes/(admin)/admin/grants/[id]/+page.server.ts`, `+page.svelte` | Create. The grant detail route `GRANT-DETAIL-MISSING` asked for. |
| `src/routes/(admin)/admin/grants/+page.server.ts`, `+page.svelte` | Modify. A4: segments, the `blocked` badge, the problem sub-row, revoked rows struck through. |
| `src/lib/components/admin/GrantStateBadge.svelte` | Modify. `blocked` takes the octagon, so a row's badge and its `Notice` do not disagree in monochrome. |
| `src/lib/server/audit/meta-keys.ts` | Modify. Declares `request_export.generated`. |
| `messages/en.json`, `messages/de.json` | Modify. Fourteen new keys. |
| `tests/unit/audit-csv.test.ts` | Modify. The writer's import path. |
| `tests/integration/access-requests.test.ts` | Modify. Segment statuses, the limit, and the pill counts. |
| `tests/integration/attribution.test.ts` | Create. The rule a decision names, including one since deleted. |
| `tests/integration/blocked-grants.test.ts` | Modify. A revoked and a lapsed grant are not blocked. |
| `tests/e2e/admin-requests.spec.ts` | Modify. A2's segments and aged badge, A3's rail, the export. |
| `tests/e2e/admin-grants.spec.ts` | Create. A4's segments, blocked badge, problem sub-row and detail route. |
| `docs/superpowers/specs/2026-09-08-admin-redesign-design.md` | Modify. The eight amendments (Task 10). |
| `docs/superpowers/backlog.md` | Modify. Closes `GRANT-DETAIL-MISSING` and `OVERVIEW-RECENT-FULL-SCAN`; narrows `NOTICE-GLYPH-COLLISION`. |

---

## Task 1: Every column carries its own cell, and its own sort

§5.2's migration: *as each screen is rebuilt in phases 4 and 5, it moves to real per-column `ColumnDef`s with sorting and `meta`, replacing that page's one large `{#if key === '…'}` chain.* The interim API stays a superset of today's, so the thirteen call sites this phase does not touch keep working with the page-wide `cell` snippet they already pass.

**[owner] Sorting arrives here rather than in phase 5.** Neither §9.1, §9.2 nor §9.3 draws a sortable header, and `TABLE_FEATURES`' own comment ties sorting's arrival to a screen that does — but it is the one capability that is cheaper to add to the funnel once than to retrofit per screen, and the repository owner chose to take it now. That comment is therefore now false and is replaced, not left to mislead (**[amends spec]**, §5.2 and Task 10).

**Two type-level facts, both established by compiling this against the tree rather than by reasoning:**

1. `AdminColumn`'s type parameter defaults to **`unknown`**, not `never`. `/admin/_states` annotates its demo columns `AdminColumn[]`; with a `never` default, `Snippet<[never]>` is not assignable to `Snippet<[DemoRow]>` and that file fails `pnpm check` with six errors that look like they are about the states sheet and are actually about this default.
2. The prop is `readonly AdminColumn<NoInfer<Row>>[]`. Without `NoInfer`, svelte-check collects an inference candidate for `Row` from the `columns` prop as well as from `rows`, resolves it to `never`, and reports the *rows* as unassignable.

**Files:**
- Modify: `src/lib/admin/table.ts`
- Modify: `src/lib/components/admin/DataTable.svelte`
- Test: `tests/unit/admin-table.test.ts` (create)

**Interfaces:**
- Produces: `AdminColumn<Row = unknown>` with `cell?: Snippet<[Row]>` and `sortValue?: (row: Row) => string | number`; `columnDefsFrom<Row extends RowData>(columns, searchText): ColumnDef<AdminFeatures, Row>[]`; `AdminFeatures = typeof TABLE_FEATURES`. `DataTable`'s `cell` prop becomes optional. Header buttons carry `data-testid="{testIdPrefix}-sort-{key}"`.
- Consumes: `TABLE_FEATURES`, `HIDE_BELOW` and the `AdminColumn` shape as phase 1 left them.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/admin-table.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { columnDefsFrom } from '../../src/lib/admin/table';

interface Row {
	id: string;
	email: string;
	createdAt: Date;
}

const row: Row = { id: 'r1', email: 'ada@acme.example', createdAt: new Date('2026-09-01T00:00:00Z') };

/**
 * `ColumnDef` is a union (display / accessor / group), so `accessorFn` is not a
 * property of every member. The defs this builds are accessor defs; reading
 * them through this shape keeps the assertions honest without widening the
 * function's return type to something `createTable` would not accept.
 */
type Built = {
	enableSorting?: boolean;
	accessorFn?: (row: Row, index: number) => unknown;
};

describe('columnDefsFrom', () => {
	it('makes a column sortable exactly when it declares a sort value', () => {
		const defs = columnDefsFrom<Row>(
			[
				{ key: 'requester', header: 'Requester' },
				{ key: 'requestedAt', header: 'Requested', sortValue: (r) => r.createdAt.getTime() }
			],
			null
		) as Built[];

		expect(defs[0]!.enableSorting).toBe(false);
		expect(defs[1]!.enableSorting).toBe(true);
		// v9's `column_getCanSort` refuses a column with no `accessorFn`, so the
		// sort value *is* the accessor. A sortable column without one renders a
		// header button that silently does nothing.
		expect(defs[1]!.accessorFn?.(row, 0)).toBe(row.createdAt.getTime());
	});

	it('keeps the search accessor on the first column when it does not sort', () => {
		const defs = columnDefsFrom<Row>(
			[
				{ key: 'requester', header: 'Requester' },
				{ key: 'requestedAt', header: 'Requested' }
			],
			(r) => r.email
		) as Built[];

		expect(defs[0]!.accessorFn?.(row, 0)).toBe(row.email);
		expect(defs[1]!.accessorFn).toBeUndefined();
	});

	it('lets a sortable first column keep the search box working', () => {
		// The global filter reads `searchText` itself — `globalFilterFn` ignores
		// the cell value — so the first column's accessor exists only to satisfy
		// v9's eligibility gate. A sort value taking its place must therefore not
		// turn filtering off, which is what makes the queue's first column
		// (requester) both searchable and sortable.
		const defs = columnDefsFrom<Row>(
			[{ key: 'requester', header: 'Requester', sortValue: (r) => r.email }],
			(r) => r.email
		) as Built[];

		expect(defs[0]!.accessorFn).toBeDefined();
		expect(defs[0]!.enableSorting).toBe(true);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:unit tests/unit/admin-table.test.ts
```

Expected: FAIL — `columnDefsFrom is not exported by src/lib/admin/table.ts`.

- [ ] **Step 3: Extend the column contract and the feature set**

Replace the whole of `src/lib/admin/table.ts` with:

```ts
import {
	columnFilteringFeature,
	createFilteredRowModel,
	createSortedRowModel,
	filterFn_includesString,
	globalFilteringFeature,
	rowSortingFeature,
	sortFn_alphanumeric,
	tableFeatures,
	type ColumnDef,
	type RowData
} from '@tanstack/svelte-table';
import type { Snippet } from 'svelte';

/**
 * The console's table features, declared once.
 *
 * v9 makes features opt-in, and the row-model slot follows its prerequisite
 * feature in the same call — `filteredRowModel` is what `globalFilteringFeature`
 * needs to do anything, and `sortedRowModel` what `rowSortingFeature` needs.
 * Declaring this per call site would mean sixteen chances to forget one.
 *
 * **Sorting arrived in phase 4.** An earlier version of this comment said it was
 * deliberately absent until a screen drew a sortable header; the repository
 * owner took it with the work screens instead, because it is one change to the
 * funnel rather than one per screen. What is still deliberately absent is
 * **pagination**, and it must stay absent: `/admin/audit` is keyset-paginated on
 * `seq`, and registering `paginatedRowModel` there would pull 1,204 events into
 * the payload while looking like an improvement (spec §5.1).
 *
 * One sorting function is registered, not the built-in registry: `auto`
 * resolution looks a name up here and warns when it is missing, so an explicit
 * `alphanumeric` per sortable column keeps the bundle to what is used and the
 * console free of dev-time warnings. It compares numeric chunks numerically, so
 * a `sortValue` may return a timestamp or an ISO string and still order right.
 */
export const TABLE_FEATURES = tableFeatures({
	columnFilteringFeature,
	globalFilteringFeature,
	rowSortingFeature,
	filteredRowModel: createFilteredRowModel(),
	sortedRowModel: createSortedRowModel(),
	filterFns: { includesString: filterFn_includesString },
	sortFns: { alphanumeric: sortFn_alphanumeric }
});

export type AdminFeatures = typeof TABLE_FEATURES;

/**
 * A column as a call site declares one.
 *
 * The type parameter defaults to `unknown` rather than `never` on purpose:
 * `/admin/_states` annotates its demo columns `AdminColumn[]`, and a `never`
 * default makes `Snippet<[never]>` unassignable to that table's row type —
 * which fails `pnpm check` in a file that has nothing to do with the change.
 */
export interface AdminColumn<Row = unknown> {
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
	 *
	 * It stays on this type rather than moving into TanStack's `columnMeta`: the
	 * meta slot is declared once for every table, so it cannot carry a
	 * row-typed `cell` snippet, and splitting one column's properties across two
	 * declarations to move a single string is worse than either.
	 */
	hideBelow?: 'sm' | 'md' | 'lg';
	/**
	 * This column's markup — §5.2's per-column cell, which is what replaces a
	 * page's one large `{#if key === '…'}` chain. Declared in the *template*, so
	 * a page builds its `columns` array in the `<DataTable columns={[…]} />`
	 * attribute: a snippet declared in markup is not in scope in `<script>`.
	 *
	 * Omitted, the column falls back to `DataTable`'s page-wide `cell` snippet,
	 * which is how the thirteen screens phases 4 and 5 have not rebuilt keep
	 * working unchanged.
	 */
	cell?: Snippet<[Row]>;
	/**
	 * What this column sorts on, and whether it sorts at all: its presence is
	 * what makes the header a button. It doubles as the column's TanStack
	 * accessor, because v9 refuses to sort a column that has none.
	 */
	sortValue?: (row: Row) => string | number;
}

/** The class that hides a column below its breakpoint. Static strings, because
 *  Tailwind cannot see a class assembled at runtime. */
export const HIDE_BELOW: Record<'sm' | 'md' | 'lg', string> = {
	sm: 'hidden sm:table-cell',
	md: 'hidden md:table-cell',
	lg: 'hidden lg:table-cell'
};

/**
 * One TanStack column def per declared column.
 *
 * Here rather than inline in the component so the two decisions it encodes can
 * be asserted without a DOM: which columns sort, and which column carries the
 * accessor the global filter's eligibility gate demands.
 *
 * No `ColumnDef.cell`: the caller owns the markup (its own `cell` snippet, or
 * the table's), and TanStack owns the row model. The accessor is the sort value
 * where there is one and the caller's `searchText` on the first column
 * otherwise — v9's `column_getCanGlobalFilter` refuses a column with no
 * `accessorFn`, so a table of pure display columns would filter nothing and the
 * search box would silently stop working.
 */
export function columnDefsFrom<Row extends RowData>(
	columns: readonly AdminColumn<Row>[],
	searchText: ((row: Row) => string) | null
): ColumnDef<AdminFeatures, Row>[] {
	return columns.map((column, index) => ({
		id: column.key,
		header: column.header,
		accessorFn:
			column.sortValue ?? (index === 0 && searchText ? (row: Row) => searchText(row) : undefined),
		enableSorting: column.sortValue !== undefined,
		sortFn: 'alphanumeric' as const
	}));
}
```

- [ ] **Step 4: Run the test and watch it pass**

```sh
pnpm test:unit tests/unit/admin-table.test.ts
```

Expected: PASS, three cases.

- [ ] **Step 5: Render the per-column cell and the sortable header**

In `src/lib/components/admin/DataTable.svelte`, change the imports:

```svelte
	import { ArrowDown, ArrowUp, ArrowUpDown } from '@lucide/svelte';
	import { createTable, type SortingState } from '@tanstack/svelte-table';
	import { columnDefsFrom, TABLE_FEATURES, HIDE_BELOW, type AdminColumn } from '$lib/admin/table';
```

Make `cell` optional and type `columns` against the row (props block):

```svelte
		cell = null,
```

```svelte
		columns: readonly AdminColumn<NoInfer<Row>>[];
```

```svelte
		/**
		 * The table's own cell renderer, for a column that declares none.
		 *
		 * `NoInfer` above is what keeps `Row` inferred from `rows` alone: with
		 * `columns` as a second inference site, svelte-check resolves `Row` to
		 * `never` and reports the *rows* as the error.
		 */
		cell?: import('svelte').Snippet<[Row, string]> | null;
```

Replace the `columnDefs` derivation and add the sorting state:

```svelte
	let columnDefs = $derived(columnDefsFrom(columns, searchText));

	// Client state, like the filter box above it: sorting is an interaction, and
	// an operator with no JavaScript gets the server's order — which every
	// screen chooses deliberately (spec §5.1).
	let sorting = $state<SortingState>([]);

	// A column's key to the column, for the header row: TanStack owns the header
	// model, the caller owns the label and the breakpoint.
	let byKey = $derived(new Map(columns.map((column) => [column.key, column])));
```

Add the sorting state and its updater to the `createTable` call, beside `globalFilter`:

```svelte
		state: {
			get globalFilter() {
				return query;
			},
			get sorting() {
				return sorting;
			}
		},
		// Without this, `setSorting` is a no-op: table-core routes every state
		// change through `on<Slice>Change` and returns early when the option is
		// absent, so a header click would update nothing and look like a broken
		// row model.
		onSortingChange: (updater) => {
			sorting = typeof updater === 'function' ? updater(sorting) : updater;
		},
```

Replace the `<thead>`'s row with the header model:

```svelte
			<tr>
				{#each table.getHeaderGroups()[0]?.headers ?? [] as header (header.id)}
					{@const column = byKey.get(header.column.id)}
					{@const sorted = header.column.getIsSorted()}
					<th
						aria-sort={sorted === 'asc'
							? 'ascending'
							: sorted === 'desc'
								? 'descending'
								: header.column.getCanSort()
									? 'none'
									: undefined}
						class="px-3 py-2.5 text-xs tracking-[0.06em] text-ink-muted uppercase
							{column?.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
					>
						{#if header.column.getCanSort()}
							{@const Glyph = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown}
							<!-- The accessible name is the header text; the glyph is
							     decoration, and `aria-sort` on the cell above is what
							     actually reports the state. -->
							<button
								type="button"
								data-testid="{testIdPrefix}-sort-{header.column.id}"
								onclick={header.column.getToggleSortingHandler()}
								class="inline-flex items-center gap-1 uppercase"
							>
								{column?.header}
								<Glyph size={12} aria-hidden="true" />
							</button>
						{:else}
							{column?.header}
						{/if}
					</th>
				{/each}
			</tr>
```

Render a column's own cell, falling back to the table's:

```svelte
					{#each columns as column (column.key)}
						<td
							class="px-3 py-2.5 align-middle text-ink
								{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
						>
							{#if column.cell}{@render column.cell(row.original)}
							{:else if cell}{@render cell(row.original, column.key)}{/if}
						</td>
					{/each}
```

- [ ] **Step 6: Prove the sixteen call sites still compile, and the states sheet with them**

```sh
npx prettier --write src/lib/admin/table.ts src/lib/components/admin/DataTable.svelte tests/unit/admin-table.test.ts
pnpm lint && pnpm check
```

Expected: both green, `0 ERRORS`. `pnpm check` is the real gate for this task — it type-checks every one of the sixteen `DataTable` call sites against the new prop types, and it is where a wrong default type parameter surfaces (see the two type-level facts above).

The click path — a header click reordering rows — is proven by e2e in Task 4, which is the first screen with a sortable header. Do not claim it works before then.

- [ ] **Step 7: Commit**

```sh
git add src/lib/admin/table.ts src/lib/components/admin/DataTable.svelte tests/unit/admin-table.test.ts
git commit -m "feat(admin): a column declares its own cell and its own sort"
```

---

## Task 2: The queue reads by segment, and the pills count what they filter

A2 needs three numbers and one filtered list. §5.1 requires the pill counts to be **server-computed** — faceted counts exist only once JS has run, and the mockups draw the numbers as part of the page — and `OVERVIEW-RECENT-FULL-SCAN` names the honest fix for the list: *a `limit` and a status filter pushed into `listRequestsForAdmin` so both callers share it.* A2 is the measurement that says so, so this task does it and the Overview becomes a caller rather than a filter.

**Files:**
- Modify: `src/lib/server/access/requests.ts`
- Modify: `src/lib/server/admin/overview.ts`
- Test: `tests/integration/access-requests.test.ts`

**Interfaces:**
- Consumes: `OPEN_REQUEST_STATUSES`, `AdminRequestRow`, `RequestSegment` (from `$lib/admin-types`).
- Produces: `listRequestsForAdmin(db, options?: ListRequestsOptions)` where `ListRequestsOptions = { statuses?: readonly AccessRequestStatus[]; limit?: number }`; `statusesForSegment(segment: RequestSegment): readonly AccessRequestStatus[] | undefined`; `requestSegmentCounts(db): Promise<Record<RequestSegment, number>>`.

- [ ] **Step 1: Write the failing test**

Append to `tests/integration/access-requests.test.ts`:

```ts
describe('the queue reads by segment', () => {
	// Rows this block created, so the cleanup can name them: the suite shares one
	// database and an unscoped delete turns this file's leftovers into another
	// file's failure.
	const mine: string[] = [];
	let requesterId: string;

	beforeAll(async () => {
		requesterId = await seedRequester(db, { email: `segment-${randomUUID()}@segments.example` });
	});

	afterAll(async () => {
		if (mine.length > 0) await db.delete(accessRequest).where(inArray(accessRequest.id, mine));
		await db.delete(requester).where(eq(requester.id, requesterId));
	});

	async function seed(status: string): Promise<string> {
		const [row] = await db
			.insert(accessRequest)
			.values({ requesterId, status })
			.returning({ id: accessRequest.id });
		mine.push(row!.id);
		return row!.id;
	}

	it('lists only the statuses a segment names', async () => {
		const open = await seed('info_requested');
		const done = await seed('approved');

		const pending = await listRequestsForAdmin(db, { statuses: statusesForSegment('pending') });
		const ids = pending.map((row) => row.id);

		// `info_requested` waits on the requester but stays in the open set, and
		// gets its own badge in the list — each row says which side the ball is
		// on (spec §8.5.2).
		expect(ids).toContain(open);
		expect(ids).not.toContain(done);

		const decided = await listRequestsForAdmin(db, { statuses: statusesForSegment('decided') });
		expect(decided.map((row) => row.id)).toContain(done);

		// `all` is not "every status": the queue never lists an unverified
		// request, and that predicate is not the segment's to relax.
		expect(statusesForSegment('all')).toBeUndefined();
		expect(await listRequestsForAdmin(db, { statuses: undefined })).not.toHaveLength(0);
	});

	it('caps at the limit, newest first', async () => {
		await seed('pending');
		const capped = await listRequestsForAdmin(db, { limit: 2 });

		expect(capped).toHaveLength(2);
		// The order the limit is applied in matters: "the newest few" is what the
		// Overview's table asks for (spec §8.4), so a limit must not hand back an
		// arbitrary window.
		expect(capped[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(capped[1]!.createdAt.getTime());
	});

	it('counts every segment, and the counts agree with the lists', async () => {
		const counts = await requestSegmentCounts(db);

		// Deltas are unnecessary here and a stronger assertion is available: the
		// integration suite runs one file at a time, so the counts and the lists
		// see the same table. What is asserted is the invariant a pill depends
		// on — that the two segments partition what the queue lists.
		expect(counts.all).toBe(counts.pending + counts.decided);
		expect(
			(await listRequestsForAdmin(db, { statuses: statusesForSegment('pending') })).length
		).toBe(counts.pending);
		expect(await listRequestsForAdmin(db, {})).toHaveLength(counts.all);
	});

	it('does not count an unverified request', async () => {
		const before = await requestSegmentCounts(db);
		const [row] = await db
			.insert(accessRequest)
			.values({ status: 'unverified', submittedEmail: `u-${randomUUID()}@segments.example` })
			.returning({ id: accessRequest.id });
		mine.push(row!.id);

		expect(await requestSegmentCounts(db)).toEqual(before);
	});
});
```

Add `listRequestsForAdmin`, `requestSegmentCounts` and `statusesForSegment` to that file's import from `../../src/lib/server/access/requests`, and make sure `randomUUID`, `inArray`, `eq`, `beforeAll`, `afterAll`, `describe`, `accessRequest`, `requester` and `seedRequester` are imported there (most already are — check rather than assume).

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/access-requests.test.ts -t 'the queue reads by segment'
```

Expected: FAIL — `statusesForSegment is not a function`.

- [ ] **Step 3: Give the queue's read its options**

In `src/lib/server/access/requests.ts`, add beside `OPEN_REQUEST_STATUSES`:

```ts
/**
 * The statuses that mean a request is done with. `unverified` is neither this
 * nor open — the queue does not list it at all — which is why `all` below is a
 * *sum* rather than a third status set.
 */
export const DECIDED_REQUEST_STATUSES = ['approved', 'denied'] as const;

/**
 * Which statuses a segment shows, or `undefined` for "every status the queue
 * lists" — which is not every status: `ne(status, 'unverified')` is not a
 * segment's to relax (spec §8.5.1).
 *
 * Here rather than in `$lib/admin-types` because the statuses are the server's
 * vocabulary and the segments are the URL's; the pills only need the names.
 */
export function statusesForSegment(
	segment: RequestSegment
): readonly AccessRequestStatus[] | undefined {
	if (segment === 'pending') return OPEN_REQUEST_STATUSES;
	if (segment === 'decided') return DECIDED_REQUEST_STATUSES;
	return undefined;
}

/**
 * What each segment pill counts.
 *
 * One grouped count, server-side, because §5.1 requires it: TanStack's faceted
 * counts exist only once JS has run, and A2 draws these numbers as part of the
 * page.
 */
export async function requestSegmentCounts(db: Db): Promise<Record<RequestSegment, number>> {
	const rows = await db
		.select({ status: accessRequest.status, count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.where(ne(accessRequest.status, 'unverified'))
		.groupBy(accessRequest.status);

	const open = new Set<string>(OPEN_REQUEST_STATUSES);
	let pending = 0;
	let decided = 0;

	for (const row of rows) {
		if (open.has(row.status)) pending += row.count;
		else decided += row.count;
	}

	// `all` is the sum rather than a fourth `count(*)`: the query already
	// excludes `unverified`, so the two segments partition what the queue lists,
	// and a separate count could disagree with them under a concurrent write —
	// on pills that sit next to each other.
	return { pending, decided, all: pending + decided };
}
```

Add the type import at the top of the file:

```ts
import type { RequestSegment } from '../../admin-types';
```

Then replace `listRequestsForAdmin`'s signature and query head:

```ts
export interface ListRequestsOptions {
	/** Which statuses to list. Omitted is every status the queue shows. */
	statuses?: readonly AccessRequestStatus[];
	/** The newest `limit` rows. Omitted lists the segment entire. */
	limit?: number;
}

/**
 * The triage queue. `unverified` rows are deliberately absent: nobody has
 * proven they control that address, there is no decision staff can make about
 * one, and listing them would put unverified email in front of an operator for
 * nothing. The sweep job deletes them.
 *
 * The status filter and the limit are pushed down to SQL rather than applied by
 * a caller, so the queue and the Overview's embedded table cannot come to
 * disagree about what the queue contains — which is what
 * `OVERVIEW-RECENT-FULL-SCAN` asked for and what A2's segments made worth
 * doing.
 */
export async function listRequestsForAdmin(
	db: Db,
	options: ListRequestsOptions = {}
): Promise<AdminRequestRow[]> {
	const base = db
		.select({
			id: accessRequest.id,
			status: accessRequest.status,
			createdAt: accessRequest.createdAt,
			decidedAt: accessRequest.decidedAt,
			decidedByStaffId: accessRequest.decidedByStaffId,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(
			options.statuses
				? and(
						ne(accessRequest.status, 'unverified'),
						inArray(accessRequest.status, [...options.statuses])
					)
				: ne(accessRequest.status, 'unverified')
		)
		.orderBy(desc(accessRequest.createdAt));

	// Applied conditionally rather than as a default cap: the queue lists
	// everything its segment holds — its search box filters the payload — and a
	// default cap would silently truncate that. The Overview is the one caller
	// that wants the newest few.
	const rows = await (options.limit === undefined ? base : base.limit(options.limit));

	if (rows.length === 0) return [];
```

The rest of the function body is unchanged.

- [ ] **Step 4: Make the Overview a caller rather than a filter**

Replace `recentRequests` in `src/lib/server/admin/overview.ts`:

```ts
/**
 * The newest few requests, for the Overview's embedded table (§8.4).
 *
 * The segment and the cap are the query's now, not this function's: phase 3
 * filtered `listRequestsForAdmin`'s whole output in memory and recorded it as
 * `OVERVIEW-RECENT-FULL-SCAN`, on the console's front door. A2 needed the same
 * filter, so it went where the entry said it belonged — into the one function
 * that answers "what is in the queue", which is what keeps this page and that
 * one from disagreeing.
 *
 * The segments follow §8.5.1's resolution: *open* is `pending` plus
 * `info_requested`, and an auto-approved row is decided, which is where A2's
 * own subtitle puts it.
 */
export async function recentRequests(
	db: Db,
	options: { segment: RequestSegment; limit: number }
): Promise<AdminRequestRow[]> {
	return listRequestsForAdmin(db, {
		statuses: statusesForSegment(options.segment),
		limit: options.limit
	});
}
```

and change that file's import to:

```ts
import {
	listRequestsForAdmin,
	openRequestSummary,
	statusesForSegment
} from '../access/requests';
```

`OPEN_REQUEST_STATUSES` goes: `recentRequests` was its only reader in this file — it built a `Set` from it to partition the queue in memory, which is the work that moved into SQL. `eslint` fails on the unused import if you leave it.

- [ ] **Step 5: Run the tests and watch them pass**

```sh
pnpm test:integration tests/integration/access-requests.test.ts tests/integration/overview.test.ts
```

Expected: PASS. `overview.test.ts` is included because its embedded-table case now goes through SQL rather than through a JS filter, and it is the assertion that says the answer did not change.

- [ ] **Step 6: Mutate, to prove the counts case can fail**

Temporarily make `requestSegmentCounts` count `info_requested` as decided (move it out of the `open` set), and re-run:

```sh
pnpm test:integration tests/integration/access-requests.test.ts -t 'counts every segment'
```

Expected: FAIL on the `counts.pending` comparison. Restore the code, re-run, expect PASS. Without this the case passes on any partition of the two numbers.

- [ ] **Step 7: Commit**

```sh
npx prettier --write src/lib/server/access/requests.ts src/lib/server/admin/overview.ts tests/integration/access-requests.test.ts
git add src/lib/server/access/requests.ts src/lib/server/admin/overview.ts tests/integration/access-requests.test.ts
git commit -m "feat(admin): the queue filters and counts by segment in SQL"
```

---

## Task 3: Which rule decided, read from the ledger

§9.1: *Auto-approved rows name their rule beneath, so nobody has to open the request to learn why no human did.* **The rule name comes from the decision's audit meta, not from re-evaluating rules now** — a rule edited since would otherwise be misattributed, and the row would assert something false about a decision already taken.

`verify.ts`'s rule path writes `access_request.approved` / `.denied` with `meta.ruleId` and an actor of type `requester`; the staff route writes the same action names with no `ruleId`. That absence is what separates the two without a second query. The *pattern* is then looked up by id, which is a weaker form of the same hazard and is deliberate — see the comment.

**Files:**
- Create: `src/lib/server/access/attribution.ts`
- Test: `tests/integration/attribution.test.ts` (create)

**Interfaces:**
- Produces: `rulesThatDecided(db, requestIds: readonly string[]): Promise<Map<string, DecidingRule>>`, `DecidingRule = { ruleId: string; pattern: string | null }`.

- [ ] **Step 1: Write the failing test**

Create `tests/integration/attribution.test.ts`:

```ts
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rulesThatDecided } from '../../src/lib/server/access/attribution';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, accessRule, requester } from '../../src/lib/server/db/schema';
import { deleteRule } from '../../src/lib/server/access/rules';
import { seedRequest, seedRequester, seedRule } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

const requests: string[] = [];
const requesters: string[] = [];
const rules: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// Scoped to rows this file created. `audit_event` is append-only by trigger
	// (drizzle/0003) and is deliberately not cleaned: the events written here are
	// the fixture, and nothing in the suite counts rows in that table.
	for (const id of requests) await db.delete(accessRequest).where(eq(accessRequest.id, id));
	for (const id of requesters) await db.delete(requester).where(eq(requester.id, id));
	for (const id of rules) await db.delete(accessRule).where(eq(accessRule.id, id));
	await close();
});

/** A request decided by a rule, as `verify.ts` records one. */
async function decidedByRule(pattern: string): Promise<{ requestId: string; ruleId: string }> {
	const requesterId = await seedRequester(db, { email: `rule-${Date.now()}@${pattern}` });
	requesters.push(requesterId);

	const requestId = await seedRequest(db, { requesterId, status: 'approved' });
	requests.push(requestId);

	const ruleId = await seedRule(db, { pattern, tiers: ['request'] });
	rules.push(ruleId);

	await recordEvent(db, {
		action: 'access_request.approved',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'access_request',
		subjectId: requestId,
		meta: { ruleId, domain: pattern, grantId: null }
	});

	return { requestId, ruleId };
}

it('names the rule a decision recorded', async () => {
	const { requestId, ruleId } = await decidedByRule('attribution-a.example');

	const found = await rulesThatDecided(db, [requestId]);

	expect(found.get(requestId)).toEqual({ ruleId, pattern: 'attribution-a.example' });
});

it('says a rule is gone rather than inventing a name for it', async () => {
	// A2's row must not go blank, and it must not guess: the id in the ledger is
	// permanent, the rule row is not.
	const { requestId, ruleId } = await decidedByRule('attribution-b.example');
	await deleteRule(db, ruleId);
	rules.splice(rules.indexOf(ruleId), 1);

	expect(await rulesThatDecided(db, [requestId])).toEqual(
		new Map([[requestId, { ruleId, pattern: null }]])
	);
});

it('reports nothing for a decision a person took', async () => {
	// The staff route writes the same action name with no `ruleId`, and that
	// absence is the whole discriminator — a request with an entry here is one
	// A2 badges auto-approved.
	const requesterId = await seedRequester(db, { email: `staff-${Date.now()}@attribution.example` });
	requesters.push(requesterId);
	const requestId = await seedRequest(db, { requesterId, status: 'approved' });
	requests.push(requestId);

	await recordEvent(db, {
		action: 'access_request.approved',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'access_request',
		subjectId: requestId,
		meta: { domain: 'attribution.example', tiers: ['request'], documentCount: 0 }
	});

	expect(await rulesThatDecided(db, [requestId]).then((found) => found.size)).toBe(0);
	// And an empty ask costs no query at all — the queue calls this with the
	// auto-decided subset, which is usually empty.
	expect((await rulesThatDecided(db, [])).size).toBe(0);
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/attribution.test.ts
```

Expected: FAIL — cannot resolve `../../src/lib/server/access/attribution`.

- [ ] **Step 3: Write the reader**

Create `src/lib/server/access/attribution.ts`:

```ts
import { and, asc, eq, inArray } from 'drizzle-orm';
import { accessRule, auditEvent } from '../db/schema';
import type { Db } from '../db';

/** The rule a decision names, and what that rule is called today. */
export interface DecidingRule {
	ruleId: string;
	/**
	 * Null when the rule has since been deleted. Its pattern survives in
	 * `access_rule.deleted`'s own meta, but recovering it from there is one audit
	 * query per row on a list page — and "a rule that no longer exists" is the
	 * honest thing to tell an operator either way.
	 */
	pattern: string | null;
}

/**
 * Which rule decided each of these requests, read from the ledger.
 *
 * A2 names the rule beneath an auto-decided row *so nobody has to open the
 * request to learn why no human did* (spec §9.1). The `ruleId` comes from the
 * decision's own audit event and never from re-evaluating rules now: rules are
 * editable and deletable, so today's answer to "which rule matches this domain"
 * is not necessarily the rule that decided. That distinction is this module's
 * whole reason to exist — a row must not assert something false about a
 * decision already taken.
 *
 * The *pattern* is then looked up by id, which is a weaker version of the same
 * hazard, taken deliberately: an edited rule is still that rule, and the
 * alternative — a second audit read per row to recover the pattern as it read
 * on the day — is one query per row on a list page. What cannot happen is a
 * *different* rule being named, because the id is what the ledger holds.
 *
 * `audit_event_subject_idx` is `(subject_type, subject_id)`, so this is an
 * indexed read of one `IN` list rather than a scan of a growing table.
 */
export async function rulesThatDecided(
	db: Db,
	requestIds: readonly string[]
): Promise<Map<string, DecidingRule>> {
	if (requestIds.length === 0) return new Map();

	const events = await db
		.select({ subjectId: auditEvent.subjectId, meta: auditEvent.meta })
		.from(auditEvent)
		.where(
			and(
				eq(auditEvent.subjectType, 'access_request'),
				inArray(auditEvent.subjectId, [...requestIds]),
				inArray(auditEvent.action, ['access_request.approved', 'access_request.denied'])
			)
		)
		// Ascending, so a later decision overwrites an earlier one below.
		// `decideRequest` refuses a second decision, so there should only ever be
		// one — but the ledger is the one table that keeps what was true before a
		// bug was fixed, and "the last decision wins" is the only reading that
		// stays right if a second row ever appears.
		.orderBy(asc(auditEvent.seq));

	const byRequest = new Map<string, string>();
	for (const event of events) {
		const ruleId = (event.meta as { ruleId?: unknown } | null)?.ruleId;
		// A staff decision writes the same action name with no `ruleId`. That
		// absence is what separates a rule decision from a human one here, with
		// no second query and no new column (spec §8.5.4).
		if (typeof ruleId === 'string' && event.subjectId) byRequest.set(event.subjectId, ruleId);
	}

	if (byRequest.size === 0) return new Map();

	const patterns = new Map(
		(
			await db
				.select({ id: accessRule.id, pattern: accessRule.pattern })
				.from(accessRule)
				.where(inArray(accessRule.id, [...new Set(byRequest.values())]))
		).map((row) => [row.id, row.pattern])
	);

	return new Map(
		[...byRequest].map(([requestId, ruleId]) => [
			requestId,
			{ ruleId, pattern: patterns.get(ruleId) ?? null }
		])
	);
}
```

- [ ] **Step 4: Run the tests and watch them pass, shuffled**

```sh
pnpm test:integration tests/integration/attribution.test.ts
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=4
```

Expected: PASS both times. The shuffle is what says the three cases do not depend on each other's rows or on declaration order.

- [ ] **Step 5: Commit**

```sh
npx prettier --write src/lib/server/access/attribution.ts tests/integration/attribution.test.ts
git add src/lib/server/access/attribution.ts tests/integration/attribution.test.ts
git commit -m "feat(admin): read which rule decided a request from the ledger"
```

---

## Task 4: A2 — the request queue

The screen: `SegmentedFilter` (Pending / Decided / All) on a query parameter, the search box kept, `RequestStateBadge` with the age-driven variant finally wired, per-column cells, and the rule named beneath an auto-decided row.

**[amends spec] The parameter is `?segment=`, and `parseSegment` is renamed `parseRequestSegment`.** The Overview namespaces its own (`?requests=`) because it embeds one list among several (§8.4); this page *is* the list, so `?requests=` would read as noise in its URL. With two segmented lists in the console a bare `parseSegment` is the kind of name that misleads, so it gains its subject; the one existing call site moves with it.

**Files:**
- Modify: `src/lib/admin-types.ts`
- Modify: `src/routes/(admin)/admin/+page.server.ts` (the rename's one call site)
- Modify: `src/routes/(admin)/admin/requests/+page.server.ts`
- Modify: `src/routes/(admin)/admin/requests/+page.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-requests.spec.ts`

**Interfaces:**
- Consumes: `listRequestsForAdmin`, `statusesForSegment`, `requestSegmentCounts` (Task 2); `rulesThatDecided` (Task 3); `AdminColumn.cell` / `.sortValue` (Task 1).
- Produces: the load returns `{ requests, counts, segment, rules }` where `rules` is `Record<string, DecidingRule>`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/e2e/admin-requests.spec.ts`:

```ts
test('the queue keeps its segment across a reload, and the pills carry counts', async ({
	page
}) => {
	// §11: segment state lives in the query string, which is the point of putting
	// it there — the view is shareable and survives a reload.
	await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// The count is deployment-wide and other workers are seeding requests of
	// their own, so what is asserted is that the pill carries a number at all —
	// any exact figure here would be a race.
	await expect(page.getByTestId('request-segment-pending')).toContainText(/\d/);

	await page.getByTestId('request-segment-decided').click();
	await expect(page).toHaveURL(/\?segment=decided$/);

	await page.reload();
	// `true`, not `page`: `SegmentedFilter` marks its selected pill
	// `aria-current="true"`, and the assertion follows the component rather than
	// what the call site intended.
	await expect(page.getByTestId('request-segment-decided')).toHaveAttribute(
		'aria-current',
		'true'
	);
});

test('a request that has waited a day reads as aged', async ({ page }) => {
	// §9.1's age-driven variant: *a pending request turns amber once it has
	// waited more than one working day.* `RequestStateBadge` has implemented this
	// since phase 3 and nothing passed it an age.
	const { requestId } = await pendingRequest();
	await db
		.update(accessRequest)
		.set({ createdAt: new Date(Date.now() - 50 * 60 * 60 * 1000) })
		.where(eq(accessRequest.id, requestId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// Two days, from `Math.floor(waitingHours / 24)`. Asserted as the aged label
	// *arriving*, never as "Offen" being absent — an absence assertion is
	// satisfied the instant it is evaluated.
	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Offen seit 2 T');
});

test('the queue sorts by a column an operator clicks', async ({ page }) => {
	// The click path for Task 1's sortable header, on the first screen that draws
	// one. Sorting is client state, so this needs a hydrated page — `gotoAdmin`
	// waits for that.
	await pendingRequest();
	await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests?segment=all');

	// The first cell's link text, not the row's: a row's `textContent` also
	// carries the company and the date, and asserting a sort on a concatenation
	// is an assertion about the wrong string.
	const emails = () => page.locator('tbody tr td:first-child a').allTextContents();

	await page.getByTestId('request-sort-requester').click();
	await expect(page.getByRole('columnheader', { name: /Anfragende Person/ })).toHaveAttribute(
		'aria-sort',
		'ascending'
	);

	const ascending = await emails();
	expect(ascending.length).toBeGreaterThan(1);
	expect([...ascending].sort()).toEqual(ascending);
});

test('an auto-approved row names the rule that decided it', async ({ page }) => {
	// §9.1, and the property that matters: the name comes from the decision's
	// audit event. A rule edited since would otherwise be misattributed.
	const domain = `auto-${randomUUID().slice(0, 8)}.example`;
	const ruleId = await createRule(db, {
		pattern: domain,
		action: 'auto_approve',
		tiers: ['request'],
		priority: 10,
		requiredLabelId: null,
		note: null
	});

	const email = `auto-${randomUUID()}@${domain}`;
	const { requestId, magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [docA],
		tiers: [],
		locale: 'de',
		linkTtlMinutes: 60
	});
	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'de',
		grantTtlDays: 30
	});
	if (!outcome.ok || outcome.status !== 'approved') {
		throw new Error(`the rule did not decide — got ${JSON.stringify(outcome)}`);
	}

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests?segment=decided');

	await expect(page.getByTestId(`request-status-${requestId}`)).toHaveText('Automatisch genehmigt');
	await expect(page.getByTestId(`request-rule-${requestId}`)).toHaveText(`Von Regel ${domain} entschieden`);

	// Rules are deployment-wide configuration, so this one goes when the case
	// does — a leftover auto-approve rule decides another spec's request.
	await deleteRule(db, ruleId);
});
```

Add to that file's imports: `createRule`, `deleteRule` from `../../src/lib/server/access/rules`, and `accessRequest` to the schema import.

- [ ] **Step 2: Run them and watch them fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-requests.spec.ts --project=app
```

Expected: FAIL — no `request-segment-*` pills, no `request-rule-*` line, no sortable header. (The `pendingRequest` cases that already existed still pass.)

- [ ] **Step 3: Rename the request-segment parser**

In `src/lib/admin-types.ts`:

```ts
/**
 * A hand-edited segment is dropped rather than 400'd — the same choice
 * `parseWindow` makes for the dashboard's window, and the audit page for its
 * date filters. The parameter is user-editable and a typo in a shared link must
 * not take down the console's front door.
 *
 * Named for its subject since phase 4: the grants list has segments of its own,
 * and two parsers over two vocabularies must not share one name.
 */
export function parseRequestSegment(value: string | null): RequestSegment {
	return REQUEST_SEGMENTS.find((segment) => segment === value) ?? DEFAULT_REQUEST_SEGMENT;
}
```

and update `src/routes/(admin)/admin/+page.server.ts`:

```ts
import { parseRequestSegment } from '$lib/admin-types';
```

```ts
	const segment = parseRequestSegment(url.searchParams.get('requests'));
```

- [ ] **Step 4: Load the segment, the counts and the rules**

Replace `src/routes/(admin)/admin/requests/+page.server.ts` entirely:

```ts
import { parseRequestSegment } from '$lib/admin-types';
import { rulesThatDecided } from '$lib/server/access/attribution';
import {
	listRequestsForAdmin,
	requestSegmentCounts,
	statusesForSegment
} from '$lib/server/access/requests';
import { getDb } from '$lib/server/db/instance';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const db = getDb();
	// `?segment=`, not the Overview's `?requests=`: that page namespaces its
	// parameter because it embeds one list among several (spec §8.4). This page
	// *is* the list.
	const segment = parseRequestSegment(url.searchParams.get('segment'));

	// Every segment's count, not this one's: the pills carry them, and a pill
	// that only counted the view you are already on would be a label.
	const [requests, counts] = await Promise.all([
		listRequestsForAdmin(db, { statuses: statusesForSegment(segment) }),
		requestSegmentCounts(db)
	]);

	// Only the rows a rule decided — decided, with no staff id (spec §8.5.4).
	// Asked as one read for the page rather than one per row, and empty on the
	// Pending segment, where it costs no query at all.
	const decidedByRule = requests
		.filter((row) => row.decidedAt !== null && row.decidedByStaffId === null)
		.map((row) => row.id);

	return {
		requests,
		counts,
		segment,
		// A plain object, not the Map: it is keyed lookup in the page, and this is
		// what `devalue` ships either way.
		rules: Object.fromEntries(await rulesThatDecided(db, decidedByRule))
	};
};
```

- [ ] **Step 5: Rebuild the screen with per-column cells**

Replace `src/routes/(admin)/admin/requests/+page.svelte` entirely:

```svelte
<script lang="ts">
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import RequestStateBadge from '$lib/components/admin/RequestStateBadge.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { REQUEST_SEGMENTS } from '$lib/admin-types';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	// The row type comes from the load through `$types`, never from
	// `$lib/server/**`: a component may not import a server module.
	type Row = PageData['requests'][number];

	// Keyed by the shared segment list, so a segment added there cannot render
	// without a label.
	const SEGMENT_LABEL = {
		pending: m.admin_requests_pending,
		decided: m.admin_requests_decided,
		all: m.admin_requests_all
	};

	// Pending first, because that is the only status carrying work; within a
	// status the newest is the one most likely being asked about. It still
	// matters under `all`, which is the segment that mixes them.
	const ORDER = ['pending', 'info_requested', 'approved', 'denied'];
	let rows = $derived(
		[...data.requests].sort(
			(a, b) =>
				ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
				b.createdAt.getTime() - a.createdAt.getTime()
		)
	);

	/**
	 * §9.1: *a pending request turns amber once it has waited more than one
	 * working day.* Computed here rather than in the load because the threshold
	 * is a day — the milliseconds between the server's render and the browser's
	 * cannot move the answer, so there is nothing for a serialised value to buy.
	 */
	function waitingHours(row: Row): number {
		return (Date.now() - row.createdAt.getTime()) / 3_600_000;
	}
</script>

{#snippet requesterCell(row: Row)}
	<a
		href={localizePath(`/admin/requests/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{row.email}
	</a>
	<span class="ml-2 text-sm text-ink-muted">{row.name}</span>
{/snippet}

{#snippet companyCell(row: Row)}{row.company}{/snippet}

{#snippet scopeCell(row: Row)}
	<!-- A request carries no groups: §4.2 keeps them off the public form. -->
	<ScopeSummary tiers={row.tiers} documentCount={row.documentCount} />
{/snippet}

{#snippet statusCell(row: Row)}
	{@const rule = data.rules[row.id]}
	<RequestStateBadge
		status={row.status}
		decidedByStaffId={row.decidedByStaffId}
		waitingHours={waitingHours(row)}
		data-testid="request-status-{row.id}"
	/>
	{#if rule}
		<!-- The rule as the *decision* named it (spec §9.1). `text-xs` is the
		     micro-label step under the retuned ladder, which is what a sub-line
		     under a badge is. -->
		<span data-testid="request-rule-{row.id}" class="mt-1 block text-xs text-ink-muted">
			{rule.pattern
				? m.admin_request_decided_by_rule({ pattern: rule.pattern })
				: m.admin_request_rule_gone()}
		</span>
	{/if}
{/snippet}

{#snippet requestedAtCell(row: Row)}{formatDate(row.createdAt, data.locale)}{/snippet}

<PageHeader title={m.nav_requests()} description={m.admin_requests_intro()} />

<DataTable
	{rows}
	testIdPrefix="request"
	searchText={(row) => [row.email, row.name, row.company, row.status].join(' ')}
	segments={REQUEST_SEGMENTS.map((value) => ({
		value,
		label: SEGMENT_LABEL[value](),
		count: data.counts[value],
		href: `${localizePath('/admin/requests', data.locale)}?segment=${value}`
	}))}
	activeSegment={data.segment}
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => row.email
		},
		{
			key: 'company',
			header: m.admin_company(),
			cell: companyCell,
			sortValue: (row) => row.company
		},
		{ key: 'scope', header: m.admin_scope(), cell: scopeCell },
		{ key: 'status', header: m.admin_status(), cell: statusCell },
		{
			key: 'requestedAt',
			header: m.admin_requested_at(),
			cell: requestedAtCell,
			sortValue: (row) => row.createdAt.getTime()
		}
	]}
/>
```

- [ ] **Step 6: Add the two new strings**

`messages/en.json`:

```json
	"admin_request_decided_by_rule": "Decided by rule {pattern}",
	"admin_request_rule_gone": "Decided by a rule that has since been deleted",
```

`messages/de.json`:

```json
	"admin_request_decided_by_rule": "Von Regel {pattern} entschieden",
	"admin_request_rule_gone": "Von einer inzwischen gelöschten Regel entschieden",
```

Both files stay sorted; insert each key in its alphabetical place.

- [ ] **Step 7: Run the e2e and watch it pass**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-requests.spec.ts tests/e2e/admin-primitives.spec.ts tests/e2e/admin-overview.spec.ts --project=app
```

Expected: PASS. `admin-primitives.spec.ts` and `admin-overview.spec.ts` are run **untouched**: the first walks every admin route for a second filled button (this screen adds none) and exercises the filtered-empty row, the second is what the segment rename could have broken.

- [ ] **Step 8: Mutate, to prove the sort case can fail**

Temporarily drop `sortValue` from the requester column and re-run:

```sh
pnpm test:e2e tests/e2e/admin-requests.spec.ts --project=app -g 'sorts by a column'
```

Expected: FAIL — the header is not a button, so the click has nothing to hit. Restore, re-run, expect PASS. This is the assertion that Task 1's runtime path works at all.

- [ ] **Step 9: Commit**

```sh
npx prettier --write "src/routes/(admin)/admin/requests/+page.server.ts" "src/routes/(admin)/admin/requests/+page.svelte" "src/routes/(admin)/admin/+page.server.ts" src/lib/admin-types.ts messages/en.json messages/de.json tests/e2e/admin-requests.spec.ts
git add -A
git commit -m "feat(admin): A2 — the queue gets segments, an aged badge and its rule names"
```

---

## Task 5: A2 — export as CSV

§9.1: *"Export as CSV" reuses the audit export's writer, and therefore inherits its formula-injection hardening.* Reusing it means moving it: it lives under `routes/(admin)/admin/audit/export/` today, and a second route reaching across route folders for it is how one copy becomes two.

**[amends spec] The export logs `request_export.generated`.** §9.1 does not say so; `audit_export.generated`'s own declaration does, and the reason transfers exactly — *the same trigger `access_report.generated` logs against: personal data leaving the box as a portable file.* This file carries every listed requester's address and name. `meta` carries the segment and a row count and never the rows, because a row's email is precisely the requester personal data §10 confines to `ip` / `ua` / `actor_id`.

**[amends spec] The gate is any signed-in staff member, not an admin.** The audit export is admin-only because the log carries every actor's IP; this file carries what the queue already shows an approver on screen. A `+server.ts` endpoint does not run the admin layout's load, so the check is explicit and is the only gate on the URL.

**Files:**
- Create: `src/lib/server/csv.ts` (moved from `src/routes/(admin)/admin/audit/export/csv.ts`, deleted there)
- Modify: `src/routes/(admin)/admin/audit/export/+server.ts`
- Modify: `tests/unit/audit-csv.test.ts`
- Create: `src/routes/(admin)/admin/requests/export/+server.ts`
- Modify: `src/lib/server/audit/meta-keys.ts`
- Modify: `src/routes/(admin)/admin/requests/+page.svelte`, `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-requests.spec.ts`

**Interfaces:**
- Consumes: `csvRow` / `csvField`, `listRequestsForAdmin`, `statusesForSegment`, `parseRequestSegment`.
- Produces: `GET /{locale}/admin/requests/export?segment=…` returning `text/csv`, and the audit action `request_export.generated`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/e2e/admin-requests.spec.ts`:

```ts
test('the queue exports the segment on screen as CSV', async ({ page }) => {
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/requests');

	// The link carries the page's own query string, so what downloads matches
	// what is on screen — the audit export's rule, and the reason this button is
	// a link rather than a form.
	await page.getByTestId('request-segment-decided').click();
	await expect(page.getByTestId('request-export')).toHaveAttribute('href', /segment=decided/);

	// `page.request` shares the browser context's cookies, so the staff session
	// applies; a fresh `APIRequestContext` would have none.
	const response = await page.request.get('/de/admin/requests/export?segment=pending');
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toContain('text/csv');
	expect(response.headers()['cache-control']).toContain('no-store');

	const body = await response.text();
	expect(body.split('\r\n')[0]).toBe(
		'"id","requested_at","status","decided_at","decided_by","email","name","company","company_domain","tiers","document_count"'
	);
	expect(body).toContain(requestId);
});

test('the export is the queue’s audience, not the audit log’s', async ({ page }) => {
	// An approver reads this queue on screen, so refusing them the same rows as
	// a file would be a gate that protects nothing.
	await signInAsApprover(page);

	const response = await page.request.get('/de/admin/requests/export');
	expect(response.status()).toBe(200);
});

test('the export refuses a caller with no staff session', async ({ page }) => {
	// A +server.ts endpoint does not run the admin layout's load, so this check
	// is the only gate on the URL. Asserted as the refusal *arriving*.
	const response = await page.request.get('/de/admin/requests/export');
	expect(response.status()).toBe(403);
});
```

Add `signInAsApprover` to that file's import from `../helpers/admin`.

- [ ] **Step 2: Run them and watch them fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-requests.spec.ts --project=app -g 'export'
```

Expected: FAIL — 404 on the export URL, and no `request-export` link.

- [ ] **Step 3: Move the writer**

```sh
git mv "src/routes/(admin)/admin/audit/export/csv.ts" src/lib/server/csv.ts
```

Amend that file's closing module comment (the paragraph beginning "Here rather than in `+server.ts`") to:

```ts
/**
 * Here rather than in either route that uses it: the audit export wrote it, and
 * the request queue's export reuses it *because* of the hardening above (spec
 * §9.1). Two copies of a formula-injection rule is one copy that stops being
 * applied. The `ua` column named above is still the reachable path — every
 * column the request export publishes is an id, an address a requester typed
 * into a form, a status or a count — and the guard is applied uniformly rather
 * than per column for exactly that reason.
 */
```

Then fix the two importers:

`src/routes/(admin)/admin/audit/export/+server.ts`:

```ts
import { csvRow } from '$lib/server/csv';
```

`tests/unit/audit-csv.test.ts`:

```ts
import { csvField, csvRow } from '../../src/lib/server/csv';
```

- [ ] **Step 4: Declare the audit action**

In `src/lib/server/audit/meta-keys.ts`, beside `audit_export.generated`:

```ts
	// The queue's CSV export, and the same discipline as the audit export above:
	// the filter that produced the file and how many rows it held, never the
	// rows. Every row carries a requester's address and name, which is the
	// personal data §10 confines to ip/ua/actor_id — the three columns erasure
	// can clear.
	'request_export.generated': ['segment', 'rowCount'],
```

- [ ] **Step 5: Write the route**

Create `src/routes/(admin)/admin/requests/export/+server.ts`:

```ts
import { error } from '@sveltejs/kit';
import { parseRequestSegment } from '$lib/admin-types';
import { listRequestsForAdmin, statusesForSegment } from '$lib/server/access/requests';
import { recordEvent } from '$lib/server/audit';
import { csvRow } from '$lib/server/csv';
import { getDb } from '$lib/server/db/instance';
import { clientIp } from '$lib/server/http/client-ip';
import type { RequestHandler } from './$types';

/** What one row of the file holds. Strings throughout: this is a file, and the
 *  formatting decisions belong here rather than in a spreadsheet's guess. */
interface RequestExportRow {
	id: string;
	requestedAt: string;
	status: string;
	decidedAt: string | null;
	decidedBy: string | null;
	email: string;
	name: string;
	company: string;
	companyDomain: string;
	tiers: string;
	documentCount: string;
}

/**
 * The file's column names, keyed by the field each one publishes — one list,
 * not a header array beside a value array, which is the coupling that ships
 * every value under the wrong header the first time either is reordered
 * (precedent: the audit export). Exhaustive over `RequestExportRow`, so a new
 * field cannot be added without naming its column.
 */
const COLUMNS: Record<keyof RequestExportRow, string> = {
	id: 'id',
	requestedAt: 'requested_at',
	status: 'status',
	decidedAt: 'decided_at',
	decidedBy: 'decided_by',
	email: 'email',
	name: 'name',
	company: 'company',
	companyDomain: 'company_domain',
	tiers: 'tiers',
	documentCount: 'document_count'
};

const FIELDS = Object.keys(COLUMNS) as (keyof RequestExportRow)[];

export const GET: RequestHandler = async (event) => {
	// Any signed-in staff member, matching the screen: an approver reads these
	// rows on the queue, so refusing them the file would be a gate that protects
	// nothing. Explicit because a +server.ts endpoint does not run the admin
	// layout's load, so this is the only gate on this URL (precedent: the audit
	// export's own `requireAdminRole` call, which differs because the audit log
	// carries every actor's IP and this does not).
	const staff = event.locals.staff;
	if (!staff) error(403, 'The request export is restricted to staff.');

	const db = getDb();
	const segment = parseRequestSegment(event.url.searchParams.get('segment'));
	const rows = await listRequestsForAdmin(db, { statuses: statusesForSegment(segment) });

	// Before the body is returned, so a download cannot complete unrecorded
	// (precedent: delivery/serve.ts, and the audit export beside it).
	await recordEvent(db, {
		action: 'request_export.generated',
		actor: { type: 'staff', id: staff.id },
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined,
		meta: { segment, rowCount: rows.length }
	});

	const exported: RequestExportRow[] = rows.map((row) => ({
		id: row.id,
		requestedAt: row.createdAt.toISOString(),
		status: row.status,
		decidedAt: row.decidedAt?.toISOString() ?? null,
		// Which side decided, from the derivation §8.5.4 already relies on: a
		// decided request with no staff id is one a rule decided. The rule's
		// *name* stays on screen — recovering it is a second read against the
		// ledger, and this file's subject is the queue, not the rules.
		decidedBy: row.decidedAt === null ? null : row.decidedByStaffId === null ? 'rule' : 'staff',
		email: row.email,
		name: row.name,
		company: row.company,
		companyDomain: row.companyDomain,
		tiers: row.tiers.join(' '),
		documentCount: String(row.documentCount)
	}));

	const lines = [
		csvRow(Object.values(COLUMNS)),
		...exported.map((row) => csvRow(FIELDS.map((field) => row[field])))
	];

	const csv = `${lines.join('\r\n')}\r\n`;
	const filename = `requests-${new Date().toISOString().slice(0, 10)}.csv`;

	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="${filename}"`,
			// Every row carries an address a person gave us. Nothing between here
			// and the operator's disk should hold a copy.
			'cache-control': 'no-store'
		}
	});
};
```

- [ ] **Step 6: Put the button on the screen**

In `src/routes/(admin)/admin/requests/+page.svelte`, add to the imports:

```svelte
	import Button from '$lib/components/ui/Button.svelte';
	import { page } from '$app/state';
```

and replace the `PageHeader` call:

```svelte
<PageHeader title={m.nav_requests()} description={m.admin_requests_intro()}>
	{#snippet actions()}
		<!-- The current query string, not just the segment: what downloads must
		     match what is on screen (the audit export's own rule). `secondary`,
		     because the work on this screen is deciding a request and A10 allows
		     one filled button per page — §11 asserts it. -->
		<Button
			href={`${localizePath('/admin/requests/export', data.locale)}${page.url.search}`}
			size="sm"
			variant="secondary"
			data-testid="request-export"
		>
			{m.admin_requests_export()}
		</Button>
	{/snippet}
</PageHeader>
```

`messages/en.json`: `"admin_requests_export": "Export CSV",`
`messages/de.json`: `"admin_requests_export": "CSV exportieren",`

- [ ] **Step 7: Run the tests and watch them pass**

```sh
pnpm test:unit tests/unit/audit-csv.test.ts tests/unit/audit-meta-keys.test.ts
pnpm test:integration tests/integration/audit-export.test.ts
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-requests.spec.ts tests/e2e/analytics.spec.ts --project=app
```

Expected: all PASS. `audit-meta-keys.test.ts` is the static guard that refuses an undeclared action name; `analytics.spec.ts` is what says the audit export still works after its writer moved.

- [ ] **Step 8: Commit**

```sh
npx prettier --write src/lib/server/csv.ts "src/routes/(admin)/admin/audit/export/+server.ts" "src/routes/(admin)/admin/requests/export/+server.ts" "src/routes/(admin)/admin/requests/+page.svelte" src/lib/server/audit/meta-keys.ts tests/unit/audit-csv.test.ts messages/en.json messages/de.json tests/e2e/admin-requests.spec.ts
git add -A
git commit -m "feat(admin): A2 exports its segment as CSV, through the audit export's writer"
```

---

## Task 6: Blocked means a **live** grant

§4 states the reading as *a **live** grant is blocked when it carries a `required` requirement row whose template has no `effectiveVersion` under the currently enabled locale set.* `blockedGrants` never filtered by liveness: it reports every grant with a broken requirement, revoked and lapsed ones included. Today that is a tile counting work nobody can do; from Task 8 it would be a **badge on a revoked row reading "Blocked"**, which is why it is fixed before a badge reads it.

**[amends spec] This changes three answers** — the Overview's blocked tile, its attention row, and A4's badge — for revoked and lapsed grants. All three read one function, which is exactly why the fix is one function.

**Files:**
- Modify: `src/lib/server/access/blocked.ts`
- Test: `tests/integration/blocked-grants.test.ts`

**Interfaces:**
- Produces: `blockedGrants(db, locales, now?: Date)`. The extra argument is optional and both existing callers are unchanged.

- [ ] **Step 1: Write the failing test**

Append to `tests/integration/blocked-grants.test.ts`:

```ts
it('stops reporting a grant once it is revoked', async () => {
	// §4 reads a **live** grant. A revoked one confers nothing, so an agreement
	// it once required that has stopped rendering is not work anybody can do —
	// and the Overview's tile counts this same set, so counting it would
	// headline a problem that does not exist.
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: ['en']
	});
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(true);

	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);
});

it('stops reporting a grant whose acceptance deadline has passed', async () => {
	// The other half of "live". An inert grant past `acceptance_due_at` reads
	// `unaccepted` and the sweep closes it; the requester is not sitting on an
	// unavailable page any more, because there is no longer anything to accept.
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: ['en']
	});
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(true);

	await db
		.update(accessGrant)
		.set({ acceptanceDueAt: new Date(Date.now() - 60_000) })
		.where(eq(accessGrant.id, grantId));

	expect((await blockedGrants(db, ['en'])).has(grantId)).toBe(false);
});
```

Add `accessGrant` to that file's schema import.

- [ ] **Step 2: Run it and watch it fail**

```sh
pnpm test:integration tests/integration/blocked-grants.test.ts
```

Expected: FAIL — both new cases report `true` where they expect `false`.

- [ ] **Step 3: Filter to live grants**

In `src/lib/server/access/blocked.ts`, change the imports and the requirements query:

```ts
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessGrant, accessGrantNda } from '../db/schema';
```

```ts
export async function blockedGrants(
	db: Db,
	locales: readonly string[],
	now = new Date()
): Promise<Map<string, BlockedAgreement[]>> {
	const [requirements, templates] = await Promise.all([
		db
			.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
			.from(accessGrantNda)
			.innerJoin(accessGrant, eq(accessGrant.id, accessGrantNda.grantId))
			.where(
				and(
					eq(accessGrantNda.disposition, 'required'),
					// **Live**, which §4's first sentence says and this query did not:
					// not revoked, and either still running or still inside the window
					// to accept. `grantState`'s two live readings, as SQL.
					//
					// Without this the set includes revoked and lapsed grants, and
					// every reader of it is wrong in the same direction: the
					// Overview's tile counts work that cannot be done, its attention
					// panel lists it, and A4's badge would label a revoked row
					// "Blocked" — over a revocation date, on a screen that gets
					// printed into audit packs.
					isNull(accessGrant.revokedAt),
					or(
						gt(accessGrant.expiresAt, now),
						and(isNull(accessGrant.expiresAt), gt(accessGrant.acceptanceDueAt, now))
					)
				)
			),
		listTemplates(db, locales)
	]);
```

Add to the module comment, after the three properties §4 requires:

```ts
 * - It reads **live** grants only. A revoked or lapsed grant confers nothing,
 *   so an agreement it required that has stopped rendering is not a problem
 *   anybody can fix — and `now` is a parameter for the same reason `locales`
 *   is, so a test can move the clock instead of the data.
```

- [ ] **Step 4: Run the tests and watch them pass**

```sh
pnpm test:integration tests/integration/blocked-grants.test.ts tests/integration/overview.test.ts
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=6
```

Expected: PASS. `overview.test.ts`'s blocked case seeds an inert grant with a future deadline, so it is live and its delta of 1 is unchanged — which is what says this narrowed the set without breaking the tile.

- [ ] **Step 5: Commit**

```sh
npx prettier --write src/lib/server/access/blocked.ts tests/integration/blocked-grants.test.ts
git add src/lib/server/access/blocked.ts tests/integration/blocked-grants.test.ts
git commit -m "fix(admin): blocked is a reading of live grants, as §4 always said"
```

---

## Task 7: The grant detail route

**[owner] `GRANT-DETAIL-MISSING` is settled by building the route.** A9 sheds Firma and Erteilt *"into the detail view"*, `/admin/grants` had a list and a `new` form, and §9.3 adds no detail route — so below `md` the granted date was shown nowhere and the backlog entry had been re-read and left open twice. The owner chose the route. It lands before the list that links to it, so no commit leaves a link pointing at a 404.

Read-only, deliberately: revocation stays on the list, where `grant-revoke-{id}` is a frozen test id and where the one write path already is. What the page adds is what the list cannot hold — the shed columns, the requirement set with each agreement's disposition, and §4's blocked reading in full.

**Files:**
- Modify: `src/lib/server/access/grants.ts`
- Create: `src/routes/(admin)/admin/grants/[id]/+page.server.ts`
- Create: `src/routes/(admin)/admin/grants/[id]/+page.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-grants.spec.ts` (create)

**Interfaces:**
- Consumes: `grantState`, `grantTiers`, `grantGroups`, `grantRequirements`, `listTemplates`, `blockedGrants`, `groupNames`.
- Produces: `getGrantForAdmin(db, id, now?): Promise<AdminGrantDetail | null>`, `AdminGrantDetail extends AdminGrantRow` with `companyDomain`, `termDays`, `requestId`.

- [ ] **Step 1: Write the failing test**

Create `tests/e2e/admin-grants.spec.ts`:

```ts
import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, ndaTemplateVersion, requester } from '../../src/lib/server/db/schema';
import { seedAgreement, seedInertGrant, seedRequester } from '../setup/fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

/**
 * A live grant waiting on one agreement, built through the server modules
 * rather than the admin forms: what these cases are about is the grants screen,
 * and driving nine editors to reach it would make them a test of the editors.
 *
 * Both enabled locales get a body — this deployment runs `LOCALES=de,en`, and a
 * version missing one is not renderable, which is the state the *blocked* case
 * has to create on purpose rather than by accident.
 */
async function inertGrant(): Promise<{ grantId: string; templateId: string; email: string }> {
	const stamp = randomUUID().slice(0, 8);
	const { templateId } = await seedAgreement(db, {
		slug: `grants-e2e-${stamp}`,
		locales: ['de', 'en']
	});
	const email = `grants-e2e-${stamp}@grants-e2e.example`;
	const requesterId = await seedRequester(db, { email });
	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });

	return { grantId, templateId, email };
}

test('a grant has a detail view, and it holds what the narrow table sheds', async ({ page }) => {
	// `GRANT-DETAIL-MISSING`: A9 sheds Firma and Erteilt "into the detail view",
	// and until this route existed they were shed into nowhere.
	const { grantId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/grants/${grantId}`);

	await expect(page.getByTestId('grant-detail-granted')).not.toBeEmpty();
	await expect(page.getByTestId('grant-detail-company')).not.toBeEmpty();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Zustimmung ausstehend');
	// The record segment is the route's to supply, and its text is the same
	// string the <h1> shows, so the bar and the heading cannot disagree (§7.3).
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText(email);

	// The frozen set, with each agreement's disposition — the half of a decision
	// an auditor asks about.
	await expect(page.getByTestId('grant-detail-requirements')).toContainText('Erforderlich');
});

test('a grant id that is not a uuid is a 404, not a 500', async ({ page }) => {
	// An unvalidated parameter reaches Postgres as a cast error, and the page
	// that should have said no 500s instead (precedent: ?/revoke).
	await signInAsAdmin(page);

	const response = await page.goto('/de/admin/grants/not-a-uuid');

	expect(response?.status()).toBe(404);
});
```

- [ ] **Step 2: Run it and watch it fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-grants.spec.ts --project=app
```

Expected: FAIL — the detail URL 404s.

- [ ] **Step 3: Read one grant**

Append to `src/lib/server/access/grants.ts`, after `listGrantsForAdmin`:

```ts
export interface AdminGrantDetail extends AdminGrantRow {
	/** For the link to the company page, which is where a domain's whole history is. */
	companyDomain: string;
	/** The term the approver chose, which is not derivable from the dates once
	 *  an inert grant's clock has not started. */
	termDays: number;
	/** Null for a staff-initiated invite: there was no request. */
	requestId: string | null;
}

/**
 * One grant, for the detail route A9's column shedding needs (spec §7.4,
 * `GRANT-DETAIL-MISSING`).
 *
 * The scope comes from `grantTiers` and `grantGroups` rather than from a fourth
 * copy of the list's batched reads: this is one row, so a per-row query *is*
 * the batched query, and the two readers cannot come to disagree about what a
 * grant's scope is.
 */
export async function getGrantForAdmin(
	db: Db,
	id: string,
	now = new Date()
): Promise<AdminGrantDetail | null> {
	const [row] = await db
		.select({
			id: accessGrant.id,
			requesterId: accessGrant.requesterId,
			requestId: accessGrant.requestId,
			termDays: accessGrant.termDays,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			revokedAt: accessGrant.revokedAt,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(eq(accessGrant.id, id))
		.limit(1);

	if (!row) return null;

	const [documents, tiers, groupIds] = await Promise.all([
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(eq(accessGrantDocument.grantId, id)),
		grantTiers(db, id),
		grantGroups(db, id)
	]);

	return {
		...row,
		tiers,
		groupIds,
		documentCount: documents[0]?.count ?? 0,
		state: grantState(row, now)
	};
}
```

Add `grantGroups` and `grantTiers` to that file's import from `./scope` (it already imports from there).

- [ ] **Step 4: Write the load**

Create `src/routes/(admin)/admin/grants/[id]/+page.server.ts`:

```ts
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { blockedGrants } from '$lib/server/access/blocked';
import { getGrantForAdmin } from '$lib/server/access/grants';
import { groupNames } from '$lib/server/access/groups';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db/instance';
import { grantRequirements } from '$lib/server/nda/requirements';
import { listTemplates } from '$lib/server/nda/templates';
import type { PageServerLoad } from './$types';

const grantId = z.string().uuid();

export const load: PageServerLoad = async ({ params, locals }) => {
	// Validated rather than passed through: a parameter that is not a uuid
	// reaches Postgres as a cast error and 500s a page that should have said no
	// (precedent: the list's ?/revoke action).
	if (!grantId.safeParse(params.id).success) error(404, 'Not found');

	const db = getDb();
	const config = getConfig();

	const grant = await getGrantForAdmin(db, params.id);
	if (!grant) error(404, 'Not found');

	const [names, requirements, templates, blocked] = await Promise.all([
		groupNames(db, locals.locale),
		grantRequirements(db, grant.id),
		// For the names and each agreement's renderability, so the list reads as
		// agreements rather than as uuids.
		listTemplates(db, config.locales),
		// §4's shared predicate, asked for one grant. It reads every required
		// requirement row to answer, which is more than this page needs — but a
		// second, narrower implementation of effectiveness is precisely what §4
		// forbids, and the badge here has to say the same thing as the tile on the
		// Overview and the row on the list.
		blockedGrants(db, config.locales)
	]);

	const byId = new Map(templates.map((template) => [template.id, template]));

	return {
		grant,
		// The same string the <h1> shows (spec §7.3).
		breadcrumb: grant.email,
		blocked: blocked.get(grant.id) ?? [],
		groupNames: names,
		requirements: requirements.map((row) => {
			const template = byId.get(row.templateId);
			return {
				templateId: row.templateId,
				disposition: row.disposition,
				reason: row.reason,
				slug: template?.slug ?? row.templateId,
				names: template?.names ?? {},
				effectiveVersionNumber: template?.effectiveVersionNumber ?? null
			};
		})
	};
};
```

- [ ] **Step 5: Write the page**

Create `src/routes/(admin)/admin/grants/[id]/+page.svelte`:

```svelte
<script lang="ts">
	import DescriptionList from '$lib/components/ui/DescriptionList.svelte';
	import GrantStateBadge from '$lib/components/admin/GrantStateBadge.svelte';
	import Notice from '$lib/components/ui/Notice.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The badge's state, not the column's: `blockedGrants` reports live grants
	// only (spec §4), so a revoked or lapsed grant keeps its own state and a live
	// one that cannot render its agreement says so.
	let state = $derived(data.blocked.length > 0 ? ('blocked' as const) : data.grant.state);
</script>

<PageHeader
	title={data.grant.email}
	description={`${data.grant.name} · ${data.grant.company}`}
	back={{ href: localizePath('/admin/grants', data.locale), label: m.nav_grants() }}
/>

{#each data.blocked as blocked (blocked.slug)}
	<!-- A4: a problem that stops a grant working gets its own block, never a red
	     sentence squeezed into a cell. -->
	<div class="mb-6 max-w-prose">
		<Notice tone="danger" title={m.admin_grant_state_blocked()} data-testid="grant-detail-blocked">
			{m.admin_grant_blocked({
				name: blocked.names[data.locale] ?? blocked.slug,
				locales:
					blocked.locales.length > 0
						? ` (${m.admin_agreement_blocked_locales({ locales: blocked.locales.join(', ') })})`
						: ''
			})}
		</Notice>
	</div>
{/each}

<div class="mb-8">
	<DescriptionList>
		<dt>{m.admin_status()}</dt>
		<dd><GrantStateBadge {state} data-testid="grant-state-{data.grant.id}" /></dd>

		<dt>{m.admin_company()}</dt>
		<dd data-testid="grant-detail-company">
			<a
				href={localizePath(`/admin/companies/${data.grant.companyDomain}`, data.locale)}
				class="underline underline-offset-4"
			>
				{data.grant.company}
			</a>
		</dd>

		<dt>{m.admin_granted_at()}</dt>
		<dd data-testid="grant-detail-granted">{formatDate(data.grant.grantedAt, data.locale)}</dd>

		<dt>{m.admin_expires_at()}</dt>
		<dd>
			{data.grant.expiresAt ? formatDate(data.grant.expiresAt, data.locale) : '—'}
		</dd>

		{#if data.grant.acceptanceDueAt}
			<dt>{m.admin_grant_acceptance_due()}</dt>
			<dd>{formatDate(data.grant.acceptanceDueAt, data.locale)}</dd>
		{/if}

		{#if data.grant.revokedAt}
			<!-- The date and nothing else: no revocation reason is recorded, and
			     none is invented here (spec §9.3, amended). -->
			<dt>{m.admin_grant_state_revoked()}</dt>
			<dd>{formatDate(data.grant.revokedAt, data.locale)}</dd>
		{/if}

		<dt>{m.admin_scope()}</dt>
		<dd>
			<ScopeSummary
				tiers={data.grant.tiers}
				groupIds={data.grant.groupIds}
				documentCount={data.grant.documentCount}
				groupNames={data.groupNames}
			/>
		</dd>
	</DescriptionList>
</div>

<div class="max-w-prose">
	<Panel title={m.admin_requirements()}>
		<ul class="grid gap-3" data-testid="grant-detail-requirements">
			{#each data.requirements as row (row.templateId)}
				<li class="grid gap-0.5">
					<span class="text-sm font-medium">{row.names[data.locale] ?? row.slug}</span>
					<span class="text-sm text-ink-muted">
						{row.disposition === 'waived'
							? m.admin_requirement_waived()
							: m.admin_requirement_required()}
						{#if row.reason}· {row.reason}{/if}
					</span>
					{#if row.disposition === 'required' && row.effectiveVersionNumber === null}
						<span class="text-sm text-danger">{m.admin_agreement_no_effective_version()}</span>
					{/if}
				</li>
			{:else}
				<li class="text-sm text-ink-muted">{m.admin_requirement_none()}</li>
			{/each}
		</ul>
	</Panel>
</div>
```

- [ ] **Step 6: Add the three new strings**

`messages/en.json`:

```json
	"admin_grant_acceptance_due": "Acceptance due",
	"admin_requirement_required": "Required",
	"admin_requirement_waived": "Waived",
```

`messages/de.json`:

```json
	"admin_grant_acceptance_due": "Zustimmung fällig bis",
	"admin_requirement_required": "Erforderlich",
	"admin_requirement_waived": "Erlassen",
```

- [ ] **Step 7: Run the tests and watch them pass**

```sh
pnpm check
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-grants.spec.ts tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: PASS. `admin-primitives.spec.ts` matters here for a reason worth stating: this page has **no** filled button, and its walk reads the nav — which does not include a detail route — so the assertion this page has to satisfy is the `pnpm check`ed breadcrumb contract instead.

- [ ] **Step 8: Commit**

```sh
npx prettier --write src/lib/server/access/grants.ts "src/routes/(admin)/admin/grants/[id]/+page.server.ts" "src/routes/(admin)/admin/grants/[id]/+page.svelte" messages/en.json messages/de.json tests/e2e/admin-grants.spec.ts
git add -A
git commit -m "feat(admin): a grant gets the detail view A9 sheds its columns into"
```

---

## Task 8: A4 — the grants list

§9.3: `SegmentedFilter`; `GrantStateBadge` extended with `blocked`; §5.3's problem sub-row; revoked rows kept visible and struck through with their time under the badge — *revoked rows staying visible matters for a console whose screens get printed into audit packs.*

**[amends spec] "and reason" comes out of §9.3.** No revocation reason is recorded: `revokeGrant` writes `revoked_at` and `revoked_by_staff_id`, the revoke form posts a grant id, and `access_grant.revoked` declares no meta keys. The owner settled it: show the time. Inventing the reason would mean either a migration this phase does not need or 500 characters of operator free text in a column that can never be corrected or redacted — which is the hazard `access_rule.*`'s `note` already taught this codebase.

**[amends spec] The segments are Live / Blocked / All, defaulting to All.** §9.3 asks for a `SegmentedFilter` without naming its segments, and the mockup is not in the repository. All is the default because this screen's stated property is that revoked rows stay visible; Live and Blocked are the filters an operator reaches for. It is also what keeps `admin-access.spec.ts`'s revoke case honest — it asserts the badge changing *in place*, which a Live default would turn into a row disappearing.

**[amends spec] `blocked` takes the octagon.** `NOTICE-GLYPH-COLLISION` said the triangle means `warn` in `Notice` and `danger` elsewhere, and that it *hardens once screens adopt `Notice`* — this is that screen: a blocked row draws a triangle badge above an octagon `Notice`, both meaning the same thing. Tone decides the shape: `danger` is the octagon. `Field`'s error triangle is out of scope (it is a shared primitive the portal renders) and the backlog entry narrows to it.

**Files:**
- Modify: `src/lib/admin-types.ts`
- Modify: `src/lib/components/admin/GrantStateBadge.svelte`
- Modify: `src/lib/components/admin/DataTable.svelte` (the `rowClass` prop, Step 6)
- Modify: `src/routes/(admin)/admin/grants/+page.server.ts`
- Modify: `src/routes/(admin)/admin/grants/+page.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-grants.spec.ts`

**Interfaces:**
- Consumes: `blockedGrants` (Task 6), `AdminColumn.cell` / `.sortValue` (Task 1), `DataTable`'s `problem` / `hasProblem` / `segments`.
- Produces: `GRANT_SEGMENTS`, `GrantSegment`, `DEFAULT_GRANT_SEGMENT`, `parseGrantSegment`, `LIVE_GRANT_STATES`, `matchesGrantSegment` in `$lib/admin-types`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/e2e/admin-grants.spec.ts`:

```ts
test('a blocked grant says so in its badge and in a row of its own', async ({ page }) => {
	// §4's first drift, on A4: the agreement was renderable when the grant was
	// minted and stopped being so afterwards. §5.3: the problem gets its own
	// full-width row directly under the grant it belongs to — never a red
	// sentence squeezed into a cell.
	const { grantId, templateId } = await inertGrant();
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Blockiert');
	// The sub-row's id is the row's plus `-problem`: `DataTable` composes row ids
	// with no `-row-` segment, so reusing the row's own would make every
	// existing row assertion a strict-mode violation.
	await expect(page.getByTestId(`grant-${grantId}-problem`)).toBeVisible();
	// The blocked sentence kept its id when it moved out of the cell (spec §10).
	await expect(page.getByTestId(`grant-blocked-${grantId}`)).toBeVisible();

	// And the Blocked pill filters to it, on a query parameter that survives a
	// reload.
	await page.getByTestId('grant-segment-blocked').click();
	await expect(page).toHaveURL(/\?segment=blocked$/);
	await page.reload();
	await expect(page.getByTestId('grant-segment-blocked')).toHaveAttribute('aria-current', 'true');
	await expect(page.getByTestId(`grant-${grantId}`)).toBeVisible();
});

test('a revoked grant stays visible, struck through, with the date it ended', async ({ page }) => {
	// §9.3, and the reason: these screens get printed into audit packs.
	const { grantId } = await inertGrant();
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	const row = page.getByTestId(`grant-${grantId}`);
	await expect(row).toBeVisible();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Entzogen');
	await expect(page.getByTestId(`grant-revoked-${grantId}`)).toContainText('Entzogen am');
	// Struck through, which is how the row reads as ended rather than as one of
	// the live ones it sits between.
	await expect(row).toHaveClass(/line-through/);
});

test('the grants list links each row to its detail view', async ({ page }) => {
	const { grantId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	await page.getByTestId(`grant-${grantId}`).getByRole('link', { name: email }).click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/grants/${grantId}$`));
});
```

- [ ] **Step 2: Run them and watch them fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-grants.spec.ts --project=app
```

Expected: FAIL — the badge reads "Zustimmung ausstehend", there are no pills, no sub-row and no link.

- [ ] **Step 3: Give the grants list its segment vocabulary**

Append to `src/lib/admin-types.ts`:

```ts
/**
 * A4's segments (spec §9.3).
 *
 * *All* is the default, and that is a decision rather than a fallback: this
 * screen's stated property is that revoked rows stay visible, *because a
 * console's screens get printed into audit packs*. Live and Blocked are the
 * filters an operator reaches for; neither is the resting state.
 *
 * They are not a partition. A blocked grant is live — that is what makes it
 * worth reporting — so it appears under both, and its badge reads `blocked` in
 * either.
 */
export const GRANT_SEGMENTS = ['live', 'blocked', 'all'] as const;
export type GrantSegment = (typeof GRANT_SEGMENTS)[number];
export const DEFAULT_GRANT_SEGMENT: GrantSegment = 'all';

/** As `parseRequestSegment`: a hand-edited value is dropped, never 400'd. */
export function parseGrantSegment(value: string | null): GrantSegment {
	return GRANT_SEGMENTS.find((segment) => segment === value) ?? DEFAULT_GRANT_SEGMENT;
}

/**
 * The two states in which a grant can still confer access, or come to — §4's
 * "live", as `grantState` names it. Shared with the server's own reading in
 * `blocked.ts`, which expresses the same two branches as SQL.
 */
export const LIVE_GRANT_STATES: readonly GrantState[] = ['active', 'pending_acceptance'];

/**
 * Whether a row belongs in a segment. Here rather than in the load because the
 * pills' counts and the rows they filter to must agree, and one predicate is
 * how that is guaranteed.
 */
export function matchesGrantSegment(
	row: { state: GrantState; blocked: readonly unknown[] },
	segment: GrantSegment
): boolean {
	if (segment === 'all') return true;
	if (segment === 'blocked') return row.blocked.length > 0;
	return LIVE_GRANT_STATES.includes(row.state);
}
```

and add the type import at the top of that file:

```ts
import type { GrantState } from './nda-types';
```

- [ ] **Step 4: Give `blocked` the octagon**

In `src/lib/components/admin/GrantStateBadge.svelte`, change the import and the glyph map:

```svelte
	import { CircleSlash, Clock, OctagonAlert } from '@lucide/svelte';
```

```svelte
	const GLYPH: Record<GrantDisplayState, Component | null> = {
		active: null,
		expired: null,
		revoked: CircleSlash,
		pending_acceptance: Clock,
		unaccepted: Clock,
		// The octagon, matching `Notice`'s `danger` tone rather than its `warn`
		// one: A4 draws this badge directly above a danger `Notice` saying the
		// same thing, and two shapes for one meaning is what
		// `NOTICE-GLYPH-COLLISION` was about. Tone decides the shape.
		blocked: OctagonAlert
	};
```

- [ ] **Step 5: Filter and count in the load**

Replace the `load` in `src/routes/(admin)/admin/grants/+page.server.ts` (the `actions` block below it is unchanged):

```ts
export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const config = getConfig();
	const segment = parseGrantSegment(url.searchParams.get('segment'));

	// Independent reads, so they go together: the group names are for the scope
	// summary and have nothing to say about which grants exist.
	const [grants, names, blocked] = await Promise.all([
		listGrantsForAdmin(db),
		groupNames(db, locals.locale),
		// §5.2's second control, and the same reading A1's Overview tile shows
		// (spec §4): approval already refuses to *create* a requirement nobody
		// could be shown, but a version can stop being renderable afterwards — a
		// locale added to LOCALES, a version retired — and then nothing else in
		// the system would say so: the requester sits on an unavailable page
		// while `acceptance_due_at` ticks down.
		blockedGrants(db, config.locales)
	]);

	const rows = grants.map((grant) => {
		const problems = blocked.get(grant.id) ?? [];
		return {
			...grant,
			blocked: problems,
			// The badge's state, not the column's. `blockedGrants` reports live
			// grants only (spec §4), so a revoked or lapsed grant keeps its own
			// state — "Blocked" over a revocation date would be a screen arguing
			// with itself.
			displayState: problems.length > 0 ? ('blocked' as const) : grant.state
		};
	});

	// Counted from the unfiltered list, so a pill cannot disagree with the rows
	// it filters to, and server-side because §5.1 requires it: TanStack's
	// faceted counts exist only once JS has run.
	return {
		grants: rows.filter((row) => matchesGrantSegment(row, segment)),
		counts: {
			live: rows.filter((row) => matchesGrantSegment(row, 'live')).length,
			blocked: rows.filter((row) => matchesGrantSegment(row, 'blocked')).length,
			all: rows.length
		},
		segment,
		groupNames: names
	};
};
```

and add to that file's imports:

```ts
import { matchesGrantSegment, parseGrantSegment } from '$lib/admin-types';
```

- [ ] **Step 6: Teach `DataTable` the row class**

One new prop, added here rather than in Task 1 because A4 is what needs it: §9.3 wants a revoked row to *read* as ended while staying visible, and a `<td>`-level class cannot strike a row through. It exists before the next step uses it, so no step in this task leaves the tree uncompilable. In `src/lib/components/admin/DataTable.svelte` add it to the props:

```svelte
		rowClass = () => '',
```

```svelte
		/**
		 * A per-row class, for a row whose *whole* state is a reading — A4's
		 * revoked grant, struck through, kept visible because these screens get
		 * printed into audit packs (spec §9.3). Not a `<td>` class: a strike has
		 * to cross the row.
		 */
		rowClass?: (row: Row) => string;
```

and on the data row:

```svelte
				<tr
					data-testid="{testIdPrefix}-{row.id}"
					class="border-t border-line hover:bg-panel-muted/60 {rowClass(row.original)}"
				>
```

- [ ] **Step 7: Rebuild the screen**

Replace `src/routes/(admin)/admin/grants/+page.svelte` entirely:

```svelte
<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '$lib/components/ui/Button.svelte';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import GrantStateBadge from '$lib/components/admin/GrantStateBadge.svelte';
	import Notice from '$lib/components/ui/Notice.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { GRANT_SEGMENTS } from '$lib/admin-types';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = PageData['grants'][number];

	const SEGMENT_LABEL = {
		live: m.admin_grants_live,
		blocked: m.admin_grant_state_blocked,
		all: m.admin_grants_all
	};
</script>

{#snippet requesterCell(row: Row)}
	<!-- A9 sheds Firma and Erteilt below md "into the detail view", and this is
	     the link to it (spec §7.4). -->
	<a
		href={localizePath(`/admin/grants/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{row.email}
	</a>
	<span class="ml-2 text-sm text-ink-muted">{row.name}</span>
{/snippet}

{#snippet companyCell(row: Row)}{row.company}{/snippet}

{#snippet scopeCell(row: Row)}
	<ScopeSummary
		tiers={row.tiers}
		groupIds={row.groupIds}
		documentCount={row.documentCount}
		groupNames={data.groupNames}
	/>
{/snippet}

{#snippet grantedAtCell(row: Row)}{formatDate(row.grantedAt, data.locale)}{/snippet}

{#snippet expiresAtCell(row: Row)}
	{row.expiresAt ? formatDate(row.expiresAt, data.locale) : '—'}
{/snippet}

{#snippet stateCell(row: Row)}
	<div class="flex items-center gap-3">
		<GrantStateBadge state={row.displayState} data-testid="grant-state-{row.id}" />
		{#if row.revokedAt}
			<!-- The time it ended, under the badge. No reason: none is recorded, and
			     none is invented here (spec §9.3, amended in phase 4). -->
			<span data-testid="grant-revoked-{row.id}" class="text-sm text-ink-muted">
				{m.admin_grant_revoked_on({ date: formatDate(row.revokedAt, data.locale) })}
			</span>
		{/if}
		<!-- Only an active grant: revoking an expired one changes nothing a
		     download path reads, and offering it suggests otherwise. `danger`,
		     because A10 makes destructive outlined until pressed — so it can never
		     be hit by muscle memory aimed at the filled Invite button above. -->
		{#if row.state === 'active'}
			<form method="POST" action="?/revoke" use:enhance>
				<input type="hidden" name="grantId" value={row.id} />
				<Button variant="danger" size="sm" data-testid="grant-revoke-{row.id}">
					{m.admin_revoke()}
				</Button>
			</form>
		{/if}
	</div>
{/snippet}

<!-- The invitation lives here rather than by the request queue: an invitation
     produces a grant and no request, so this list is where an operator who
     wants to hand out access without being asked looks for it. -->
<PageHeader title={m.nav_grants()} description={m.admin_grants_intro()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/grants/new', data.locale)}
			data-testid="grant-invite"
		>
			{m.admin_invite()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.grants}
	testIdPrefix="grant"
	searchText={(row) => [row.email, row.name, row.company, row.displayState].join(' ')}
	segments={GRANT_SEGMENTS.map((value) => ({
		value,
		label: SEGMENT_LABEL[value](),
		count: data.counts[value],
		href: `${localizePath('/admin/grants', data.locale)}?segment=${value}`
	}))}
	activeSegment={data.segment}
	rowClass={(row) => (row.revokedAt ? 'line-through decoration-1' : '')}
	hasProblem={(row) => row.blocked.length > 0}
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => row.email
		},
		// A9: "the columns Firma and Erteilt move into the detail view" (spec
		// §7.4). CSS rather than TanStack column visibility, so a no-JS narrow
		// viewport sheds them too (spec §5.1) — and since phase 4 there is a
		// detail view for them to move into.
		{
			key: 'company',
			header: m.admin_company(),
			hideBelow: 'md',
			cell: companyCell,
			sortValue: (row) => row.company
		},
		{ key: 'scope', header: m.admin_scope(), cell: scopeCell },
		{
			key: 'grantedAt',
			header: m.admin_granted_at(),
			hideBelow: 'md',
			cell: grantedAtCell,
			sortValue: (row) => row.grantedAt.getTime()
		},
		{
			key: 'expiresAt',
			header: m.admin_expires_at(),
			cell: expiresAtCell,
			// Nulls last under either direction: an inert grant has no end date,
			// and an operator sorting by expiry is looking for the next one to
			// deal with.
			sortValue: (row) => row.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER
		},
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
>
	{#snippet problem(row)}
		<!-- §5.3's full-width sub-row. A4: *a problem that stops a grant working
		     gets its own full-width row directly under the grant it belongs to —
		     never a red sentence squeezed into a cell.* -->
		{#each row.blocked as blocked (blocked.slug)}
			<Notice tone="danger" title={m.admin_grant_state_blocked()} data-testid="grant-blocked-{row.id}">
				{m.admin_grant_blocked({
					name: blocked.names[data.locale] ?? blocked.slug,
					locales:
						blocked.locales.length > 0
							? ` (${m.admin_agreement_blocked_locales({ locales: blocked.locales.join(', ') })})`
							: ''
				})}
			</Notice>
		{/each}
	{/snippet}
</DataTable>
```

- [ ] **Step 8: Add the three new strings**

`messages/en.json`:

```json
	"admin_grant_revoked_on": "Revoked {date}",
	"admin_grants_all": "All",
	"admin_grants_live": "Live",
```

`messages/de.json`:

```json
	"admin_grant_revoked_on": "Entzogen am {date}",
	"admin_grants_all": "Alle",
	"admin_grants_live": "Laufend",
```

- [ ] **Step 9: Run the tests and watch them pass**

```sh
pnpm check
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-grants.spec.ts tests/e2e/admin-access.spec.ts tests/e2e/admin-requests.spec.ts tests/e2e/admin-primitives.spec.ts tests/e2e/nda-journey.spec.ts --project=app
```

Expected: all PASS, and `admin-access.spec.ts`, `admin-primitives.spec.ts` and `nda-journey.spec.ts` **untouched** — they are the three files that assert on this screen's frozen ids (`grant-state-{id}`, `grant-revoke-{id}`, the narrow-viewport column shedding, `grant-{id}` containing an em dash).

- [ ] **Step 10: Mutate, to prove the blocked case can fail**

Temporarily set `displayState` to `grant.state` unconditionally in the load, and re-run:

```sh
pnpm test:e2e tests/e2e/admin-grants.spec.ts --project=app -g 'blocked grant says so'
```

Expected: FAIL on the badge text. Restore, re-run, expect PASS. Then do the same for the sub-row by temporarily returning `hasProblem={() => false}`: expected FAIL on `grant-{id}-problem`.

- [ ] **Step 11: Commit**

```sh
npx prettier --write src/lib/admin-types.ts src/lib/components/admin/GrantStateBadge.svelte src/lib/components/admin/DataTable.svelte "src/routes/(admin)/admin/grants/+page.server.ts" "src/routes/(admin)/admin/grants/+page.svelte" messages/en.json messages/de.json tests/e2e/admin-grants.spec.ts
git add -A
git commit -m "feat(admin): A4 — segments, a blocked badge and a problem row of its own"
```

---

## Task 9: A3 — the request detail

§9.2 is *layout only*: the one-form-three-submits pattern already exists as `?/approve`, `?/deny`, `?/requestInfo` with `formaction`. The work is the right rail with its three labelled blocks, restating Deny as `danger`, and the "This requester before" panel — a short keyset read of that requester's audit events, read-only, linking to the existing company page.

**One correction A3's own annotation needs, carried into a comment:** with a single form, Enter submits the first submit button **in DOM order** wherever the cursor is — not only inside the approve block. The property holds because Approve is first, and reordering the rail for visual reasons would silently move what Enter does.

**Files:**
- Modify: `src/routes/(admin)/admin/requests/[id]/+page.server.ts`
- Modify: `src/routes/(admin)/admin/requests/[id]/+page.svelte`
- Modify: `messages/en.json`, `messages/de.json`
- Test: `tests/e2e/admin-requests.spec.ts`

**Interfaces:**
- Consumes: `queryEvents`, `RequestStateBadge`.
- Produces: the load additionally returns `history: { id: string; at: Date; action: string }[]`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/e2e/admin-requests.spec.ts`:

```ts
test('the decision rail keeps Approve as the page’s only filled button', async ({ page }) => {
	// §9.2, and §11's assertion stated on the screen it was written for. A10:
	// destructive is outlined until pressed, so it can never be hit by muscle
	// memory aimed at a filled button.
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await expect(page.locator('[data-variant="primary"]')).toHaveCount(1);
	await expect(page.getByTestId('decision-approve')).toHaveAttribute('data-variant', 'primary');
	await expect(page.getByTestId('decision-deny')).toHaveAttribute('data-variant', 'danger');
	// The term field belongs to the block whose button uses it.
	await expect(
		page.getByTestId('decision-approve-block').getByTestId('decision-term-days')
	).toBeVisible();
});

test('the request detail shows what this requester did before', async ({ page }) => {
	// §9.2's panel. Verification records `access_request.pending` against the
	// requester, so a verified request has a history by construction.
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);

	await expect(page.getByTestId('request-history')).toContainText('access_request.pending');

	// And it leads to the company page, which is where a domain's whole history
	// already lives.
	await page.getByTestId('request-history-company').click();
	await expect(page).toHaveURL(/\/de\/admin\/companies\//);
});

test('a decided request still shows its status and its history', async ({ page }) => {
	// The form goes away on a decision; the record does not.
	const { requestId } = await pendingRequest();
	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await page.getByTestId('decision-approve').click();

	await expect(page.getByTestId('request-detail-status')).toHaveText('Genehmigt');
	await expect(page.getByTestId('request-history')).toBeVisible();
	await expect(page.getByTestId('decision-approve')).toHaveCount(0);
});
```

- [ ] **Step 2: Run them and watch them fail**

```sh
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-requests.spec.ts --project=app -g 'rail|requester did before|decided request still'
```

Expected: FAIL — Deny is `secondary`, there is no `decision-approve-block` and no `request-history`.

- [ ] **Step 3: Read the requester's own history**

In `src/routes/(admin)/admin/requests/[id]/+page.server.ts`, add the import:

```ts
import { queryEvents } from '$lib/server/audit';
```

The existing `Promise.all` and its six entries are **unchanged**: the history is keyed on the *requester*, and that id is only known once `getRequestForAdmin` has returned, so it cannot join that batch. Add it as one await directly after the 404 guard:

```ts
	if (!request) error(404, 'Not found');

	// §9.2's "This requester before". Keyed on the actor rather than on the
	// request, which is both what the panel is about and why a purged
	// requester's history correctly comes back empty: pseudonymised events no
	// longer carry an actor id.
	//
	// Projected rather than passed through. A load's return value is serialised
	// to the browser whether a component reads it or not, and `queryEvents`
	// returns whole rows — including this requester's `ip` and `ua`, two of the
	// three columns §10 confines their personal data to. The panel renders a
	// date and an action name (precedent: the companies page, which lists its
	// returned fields one by one for exactly this reason).
	const history = (await queryEvents(db, { actorId: request.requesterId, limit: 5 })).map(
		(event) => ({ id: event.id, at: event.at, action: event.action })
	);
```

and add `history` to the returned object, beside `request` and `breadcrumb`.

- [ ] **Step 4: Build the rail**

In `src/routes/(admin)/admin/requests/[id]/+page.svelte`, replace the status badge's maps and its `<dd>` with the shared component, and add the history panel and the rail.

Imports: drop `Badge`, add

```svelte
	import RequestStateBadge from '$lib/components/admin/RequestStateBadge.svelte';
```

Delete the local `STATUS_LABEL` and `STATUS_TONE` constants (the component holds an exhaustive `Record`, which is what makes a sixteenth state a compile error rather than a raw enum string in a neutral pill), and replace the status row:

```svelte
		<dt>{m.admin_status()}</dt>
		<dd data-testid="request-detail-status">
			<RequestStateBadge
				status={data.request.status}
				decidedByStaffId={data.request.decidedByStaffId}
				waitingHours={(Date.now() - data.request.createdAt.getTime()) / 3_600_000}
			/>
		</dd>
```

Add the history panel directly after the `DescriptionList`'s wrapper `</div>`:

```svelte
<div class="mb-8 max-w-prose">
	<Panel title={m.admin_request_history()}>
		<!-- Raw action names in a mono list, exactly as /admin/requesters/[id]
		     renders them: an action name is a permanent identifier, and
		     translating it would invent a vocabulary the audit log does not have. -->
		<ul class="grid gap-1 font-mono text-sm" data-testid="request-history">
			{#each data.history as event (event.id)}
				<li>{formatDate(event.at, data.locale)} · {event.action}</li>
			{:else}
				<li class="font-sans text-ink-muted">{m.admin_no_entries()}</li>
			{/each}
		</ul>
		<a
			href={localizePath(`/admin/companies/${data.request.companyDomain}`, data.locale)}
			data-testid="request-history-company"
			class="mt-3 inline-block text-sm text-accent underline underline-offset-4"
		>
			{m.admin_request_history_company({ domain: data.request.companyDomain })}
		</a>
	</Panel>
</div>
```

Then restructure the form. Exactly two things move out of today's `Panel`: the **term-days `<label>`** (with its `decision-term-hint` span) and the **`<div class="flex flex-wrap gap-3">` holding the three buttons**. Everything else stays inside it, verbatim and in order — the scope `<fieldset>`, the groups `<fieldset>`, the requirements `<fieldset>`, and the reason `<label>` with its `Textarea`. The reason stays in the main column deliberately: it is posted whichever submit fires, and filing it under Deny would say something false about a field the approval mail also renders.

```svelte
{#if !decided}
	<form method="POST" class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
		<Panel>
			<div class="space-y-5">
				<!-- The scope, groups and requirements fieldsets and the reason
				     textarea, exactly as they are today. -->
			</div>
		</Panel>

		<!-- A3's right rail, three labelled blocks.
		
		     Approve is the **first submit button in DOM order**, which is what
		     makes Enter mean "approve" wherever the cursor is — A3's annotation
		     says "inside the approve block", and with one form that is not what
		     the browser does. Reordering these blocks for visual reasons would
		     silently move what Enter submits. -->
		<div class="grid gap-4">
			<div data-testid="decision-approve-block">
				<Panel title={m.admin_decision_approve()}>
					<div class="grid gap-3">
						<label class="block">
							<span class="mb-1 block text-sm font-medium">{m.admin_decision_term_days()}</span>
							<Input
								type="number"
								min="1"
								max="3650"
								name="termDays"
								value={termDays}
								oninput={(event) => (termOverride = event.currentTarget.valueAsNumber)}
								data-testid="decision-term-days"
							/>
							<span data-testid="decision-term-hint" class="mt-1 block text-sm text-ink-muted">
								{#if outstanding > 0}
									{m.admin_term_from_acceptance()}
								{:else if resolvedExpiry}
									{m.admin_term_until({ date: formatDate(resolvedExpiry, data.locale) })}
								{/if}
							</span>
						</label>
						<Button variant="primary" formaction="?/approve" data-testid="decision-approve">
							{m.admin_decision_approve()}
						</Button>
					</div>
				</Panel>
			</div>

			<Panel title={m.admin_decision_deny()}>
				<div class="grid gap-3">
					<p class="text-sm text-ink-muted">{m.admin_decision_deny_hint()}</p>
					<!-- A10: destructive is outlined until pressed, filling only on
					     :active, so it can never be hit by muscle memory aimed at a
					     filled button. Approve stays the page's only filled one, which
					     is what §11 asserts. -->
					<Button variant="danger" formaction="?/deny" data-testid="decision-deny">
						{m.admin_decision_deny()}
					</Button>
				</div>
			</Panel>

			<Panel title={m.admin_decision_request_info()}>
				<div class="grid gap-3">
					<p class="text-sm text-ink-muted">{m.admin_decision_request_info_hint()}</p>
					<Button
						variant="secondary"
						formaction="?/requestInfo"
						data-testid="decision-request-info"
					>
						{m.admin_decision_request_info()}
					</Button>
				</div>
			</Panel>
		</div>
	</form>
{/if}
```

- [ ] **Step 5: Add the four new strings**

`messages/en.json`:

```json
	"admin_decision_deny_hint": "The reason above is sent to the requester.",
	"admin_decision_request_info_hint": "Stays open — the follow-up happens outside this system.",
	"admin_request_history": "This requester before",
	"admin_request_history_company": "All activity for {domain} →",
```

`messages/de.json`:

```json
	"admin_decision_deny_hint": "Der oben angegebene Grund wird der anfragenden Person mitgeteilt.",
	"admin_decision_request_info_hint": "Bleibt offen — die Rückfrage erfolgt außerhalb dieses Systems.",
	"admin_request_history": "Diese Person bisher",
	"admin_request_history_company": "Alle Aktivitäten für {domain} →",
```

- [ ] **Step 6: Run the tests and watch them pass**

```sh
pnpm check
lsof -ti :4173 | xargs kill
pnpm test:e2e tests/e2e/admin-requests.spec.ts tests/e2e/admin-primitives.spec.ts --project=app
```

Expected: PASS, including the six decision cases this file already had — they drive `decision-term-days`, `textarea[name="reason"]`, `requirement-waive` and the three submits, all of which moved on screen and none of which changed id.

- [ ] **Step 7: Mutate, to prove the one-primary case can fail**

Temporarily make Deny `variant="primary"` and re-run:

```sh
pnpm test:e2e tests/e2e/admin-requests.spec.ts --project=app -g 'only filled button'
```

Expected: FAIL with a count of 2. Restore, re-run, expect PASS.

- [ ] **Step 8: Commit**

```sh
npx prettier --write "src/routes/(admin)/admin/requests/[id]/+page.server.ts" "src/routes/(admin)/admin/requests/[id]/+page.svelte" messages/en.json messages/de.json tests/e2e/admin-requests.spec.ts
git add -A
git commit -m "feat(admin): A3 — a decision rail, an outlined Deny and the requester's history"
```

---

## Task 10: Amend the spec, close the backlog entries, gate the phase

Eight decisions in this plan depart from the spec as written. The spec is the governing document and is cited from code comments, so it says what the code does or it misleads the next reader — the same correction §2.3 carries from phase 1, §7 from phase 2 and §8 from phase 3.

**Files:**
- Modify: `docs/superpowers/specs/2026-09-08-admin-redesign-design.md`
- Modify: `docs/superpowers/backlog.md`
- Modify: `docs/superpowers/plans/2026-09-10-admin-redesign-phase-4-work-screens.md`

- [ ] **Step 1: Amend §5.2 and §5.1**

Record that per-column column defs landed as `AdminColumn<Row>` entries carrying their own `cell` snippet — declared in the template, because a snippet declared in markup is not in scope in `<script>` — and that **sorting arrived with them** rather than in phase 5, by the repository owner's decision, so `TABLE_FEATURES`' "sorting is deliberately absent" is now false and has been replaced. Record that `hideBelow` stayed on the column rather than moving into TanStack's `columnMeta`: that slot is declared once per table, so it cannot carry a row-typed `cell` snippet, and splitting one column's properties across two declarations to move a single string buys nothing. §5.1's no-JS rule is untouched and is why: the breakpoint is still a class, not column visibility.

- [ ] **Step 2: Amend §4**

Record that the reading is now restricted to **live** grants — not revoked, and either running or still inside the acceptance window — which is what §4's first sentence always said and what the implementation did not do. Name the three answers that changed for a revoked or lapsed grant: the Overview's tile, its attention row, and A4's badge. Add `now` to the stated signature and say why it is a parameter (the same reason `locales` is).

- [ ] **Step 3: Amend §9.1**

Record three things. The parameter is `?segment=` and `parseSegment` is now `parseRequestSegment`, with the Overview keeping `?requests=` because it namespaces a list among several (cross-reference §8.4). The rule beneath an auto-decided row takes its **id** from the decision's audit event and its **pattern** from the rule row today, and a rule since deleted reads as deleted rather than as nothing. The CSV export logs `request_export.generated` (`segment`, `rowCount`), is gated on any signed-in staff member rather than on an admin — the queue's audience, not the audit log's — and publishes `decided_by` (`staff` / `rule`) but not the rule pattern; the writer moved to `$lib/server/csv.ts` so that two routes share one implementation of the formula-injection rule.

- [ ] **Step 4: Amend §9.3 and §7.4**

Record that "and reason" comes out of §9.3: no revocation reason is recorded anywhere, and none was invented — the struck-through row and the detail view both carry the revocation *date*. Record the segments (Live / Blocked / All, defaulting to All, not a partition) and why All is the resting state. Record that §7.4's promise is kept: `/admin/grants/[id]` exists, read-only, and the columns A9 sheds below `md` are shown there; revocation stays on the list, where the write path and its frozen test id already are.

- [ ] **Step 5: Amend §9.2 and §12**

§9.2: the term field moved into the Approve block, the reason stayed in the main column (it is posted whichever submit fires, and labelling it under Deny would have been a lie), each rail block carries a one-line hint, and Deny is `danger`. §12's phase 4 line records what landed: A2, A3, A4 and a grant detail route the spec did not schedule, with sorting brought forward from phase 5.

- [ ] **Step 6: Close two backlog entries and narrow a third**

- `GRANT-DETAIL-MISSING` — **closed.** `/admin/grants/[id]` exists; A9's shed columns land there. Record the shape of the resolution (read-only, revocation stays on the list) so a later reader does not re-open it looking for a revoke button.
- `OVERVIEW-RECENT-FULL-SCAN` — **closed.** The limit and the status filter went into `listRequestsForAdmin`, exactly as the entry said the honest fix would; A2 was the measurement that made it worth doing.
- `NOTICE-GLYPH-COLLISION` — **narrowed** to `Field`'s validation error, which draws a triangle inside a `text-danger` span. `GrantStateBadge`'s `blocked` now takes the octagon, because A4 draws it directly above a danger `Notice`. Record the rule that settled it: tone decides the shape.
- `REDESIGN-MOCKUPS-MISSING` — re-read and still open. Say so, and say what phase 4 had to decide without them (A4's segments, the rail's hints), so phase 6's screenshot pass knows what to check first.

- [ ] **Step 7: Tick this plan's checkboxes**

Every `- [ ]` in this file becomes `- [x]`. Phase 2 shipped with all 55 unticked and the git log was the only record of progress — the state that let a strict-mode violation sit unnoticed in a spec file for four commits.

- [ ] **Step 8: Run the whole suite**

```sh
lsof -ti :4173 | xargs kill
pnpm lint && pnpm check && pnpm test:unit && pnpm test:integration && pnpm test:e2e
```

Expected: all green. Then run the integration suite shuffled, because this phase adds one integration file and changes two:

```sh
pnpm test:integration --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=10
```

§11's contract-preservation rule says every spec but the ones this plan names should pass on markup this phase changed. The files this plan edits deliberately are `tests/e2e/admin-requests.spec.ts` and the new `tests/e2e/admin-grants.spec.ts`. **A third spec needing a change is a signal that a frozen test id or accessible name moved** — find out which before editing it.

- [ ] **Step 9: Commit**

```sh
npx prettier --write docs/superpowers/specs/2026-09-08-admin-redesign-design.md docs/superpowers/backlog.md docs/superpowers/plans/2026-09-10-admin-redesign-phase-4-work-screens.md
git add -A
git commit -m "docs(admin): amend §4, §5 and §9 where phase 4 decided what they left open"
```

---

## Notes for the executor

**The table layer is the phase's only shared surface, and `pnpm check` is its test.** Task 1 changes a prop type on a component with sixteen call sites; the two type-level facts recorded in that task were each found by compiling against the tree, and both present as errors in files that have nothing to do with the change. If `_states/+page.svelte` starts failing, the default type parameter is wrong, not the states sheet.

**Nothing may re-derive a rule decision.** Task 3 exists because "which rule decided this" and "which rule matches this domain today" are different questions with the same shape. If you find yourself calling `decideFromRules` or `matchRule` from a page load, stop — the answer is in the ledger.

**§4's predicate has one implementation, and now one liveness rule.** After Task 6 the blocked set is live grants only. Three surfaces read it. If a fourth appears and filters liveness itself, the two will disagree in the direction that is cheaper to compute, which is the failure §4's own text warns about.

**The frozen ids move on screen and keep their names.** `grant-blocked-{id}` moves out of a cell into a sub-row; `decision-term-days` moves into the rail; `request-status-{id}` moves onto a different component. Every one of them keeps its id, and the existing specs that drive them are the evidence — which is why `admin-access.spec.ts`, `admin-primitives.spec.ts` and `nda-journey.spec.ts` must stay untouched.

**e2e evidence needs a fresh server.** `lsof -ti :4173 | xargs kill` before any run you cite. `reuseExistingServer` is true locally, and a stale server serves the previous build and hands back a pass that proves nothing. Two of this plan's tasks ask you to mutate the code and watch a case fail; a stale server makes that ritual meaningless in both directions.

**The e2e database is minted empty per run and each spec seeds its own fixtures.** Do not write a case that depends on rows another spec happens to create — and do delete the deployment-wide configuration a case creates, which for Task 4's auto-approve rule means deleting the rule.
