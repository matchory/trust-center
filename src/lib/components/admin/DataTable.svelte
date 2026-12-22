<script lang="ts" generics="Row extends { id: string }">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { ArrowDown, ArrowUp, ArrowUpDown, ArrowRight, ChevronRight } from '@lucide/svelte';
	import { createTable, type SortingState } from '@tanstack/svelte-table';
	import {
		columnDefsFrom,
		TABLE_FEATURES,
		HIDE_BELOW,
		STACKED,
		type AdminColumn,
		type RowAction
	} from '#lib/admin/table.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import RowMenu from '#lib/components/admin/RowMenu.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		rows,
		columns,
		searchText = null,
		cell = null,
		testIdPrefix = 'row',
		segments = null,
		activeSegment = '',
		problem = null,
		hasProblem = () => true,
		expand = null,
		aside = null,
		rowClass = () => '',
		density = 'default',
		actions = null,
		empty = null
	}: {
		rows: readonly Row[];
		columns: readonly AdminColumn<NoInfer<Row>>[];
		/** The searchable text for a row. Filtering is client-side: a trust
		 * center has tens of entries, and the whole list is already in the
		 * payload.
		 *
		 * **Null is how a table says it has no search box** — A1's embedded
		 * table and A5's server-filtered log are the two. This replaced a
		 * separate `search` boolean: the pair could express `search` with no
		 * `searchText`, a box that matches everything, which is not a state any
		 * caller wants and which the one call site that set `search={false}`
		 * had to pass a do-nothing function to avoid. */
		searchText?: ((row: Row) => string) | null;
		/**
		 * The table's own cell renderer, for a column that declares none.
		 *
		 * `NoInfer` on `columns` above is what keeps `Row` inferred from `rows`
		 * alone: with `columns` as a second inference site, svelte-check resolves
		 * `Row` to `never` and then reports the *rows* as the error.
		 */
		cell?: import('svelte').Snippet<[Row, string]> | null;
		testIdPrefix?: string;
		/** A1's embedded table has none; A2 and A4 do. */
		segments?:
			readonly { value: string; label: string; count?: number | null; href: string }[] | null;
		activeSegment?: string;
		/**
		 * A4's full-width row beneath its own row: *a problem that stops a grant
		 * working gets its own full-width row directly under the grant it belongs
		 * to — never a red sentence squeezed into a cell.* Rendered only when the
		 * snippet emits something.
		 */
		problem?: import('svelte').Snippet<[Row]> | null;
		/**
		 * Which rows have one. Spec §5.3 calls `problem` a *per-row* snippet, but
		 * a snippet cannot be asked whether it would render anything, so guarding
		 * on the prop alone put an empty bordered sub-row under **every** row.
		 * Nothing outside this component rendered `problem` until the states
		 * sheet, so nothing noticed. The default keeps the whole-table case (every
		 * row has a problem) a one-prop call.
		 */
		hasProblem?: (row: Row) => boolean;
		/**
		 * A5's row disclosure: a chevron at the **left** of the row, opening a
		 * full-width panel under it. Given, the table grows a leading toggle
		 * column and a hidden sub-row per row; omitted, nothing changes.
		 *
		 * The toggle is a `<details>` and the sub-row is revealed by CSS rather
		 * than by client state, because §5.1 allows interaction to need
		 * JavaScript but not *rendering*, and an operator without it would
		 * otherwise lose the meta JSON entirely. The selector is `reveals-next`,
		 * declared once in `app.css` beside `dark`: CSS has no previous-sibling
		 * combinator, so the rule has to be written from the data row outward,
		 * and naming it there keeps that out of the row template.
		 */
		expand?: import('svelte').Snippet<[Row]> | null;
		/**
		 * A1's embedded table (§8.4): the filter bar moves **inside** the card, on
		 * one line with the result count and whatever this snippet renders at its
		 * right-hand end — A1's *"All requests →"*.
		 *
		 * One prop rather than a snippet plus an `embedded` flag: the two were
		 * never independent, the one caller always set both, and a snippet passed
		 * without the flag rendered nowhere at all. Its presence *is* the
		 * decision. Absent, the bar floats above the card, which is what A2 and A4
		 * draw for their own lists.
		 */
		aside?: import('svelte').Snippet | null;
		/**
		 * A per-row class, for a row whose *whole* state is a reading — A4's
		 * revoked grant, struck through, kept visible because these screens get
		 * printed into audit packs (spec §9.3). Not a `<td>` class: a strike has
		 * to cross the row.
		 */
		rowClass?: (row: Row) => string;
		/**
		 * Row height. `dense` is A5's 32px audit row (spec §9.4): a hundred
		 * immutable events read as a ledger, and 40px rows turn one screen of
		 * history into three.
		 *
		 * A prop rather than a class the caller passes, because the padding is on
		 * the `<td>` and a caller has no handle on those — and because two
		 * densities is the whole design, so a free-form class would invite a
		 * third that matches neither.
		 */
		density?: 'default' | 'dense';
		/**
		 * A trailing column of what an operator can do to each row
		 * (`REDESIGN-ROW-AFFORDANCES`): A1's and A2's `Review` / `Open →`, A4's
		 * `…`. One shape for every screen, decided here by count — a row with one
		 * action shows it as itself, a row with several shows a `…` menu, a row
		 * with none shows nothing. Absent, the table has no such column.
		 */
		actions?: ((row: Row) => readonly RowAction[]) | null;
		/**
		 * The list's empty state — a title, what the item is for, and the first
		 * action where the person may take it — rendered **instead of** the bar
		 * and the table when there are no rows: a header row over nothing, and a
		 * search box over nothing to search, said the list was broken rather
		 * than new.
		 *
		 * A list whose rows are one segment's passes it only while the whole
		 * list is empty, since its counts say so and this component cannot. An
		 * empty segment of a list that has rows elsewhere keeps its bar, so the
		 * other segments stay one click away, and says so in a line of its own.
		 */
		empty?: import('svelte').Snippet | null;
	} = $props();

	let query = $state('');

	// The mapping lives in `#lib/admin/table.ts` so that what it decides — which
	// columns sort, and which column carries the accessor the global filter's
	// eligibility gate demands — can be asserted without a DOM.
	let columnDefs = $derived(columnDefsFrom(columns, searchText));

	// Client state, like the filter box above it: sorting is an interaction, and
	// an operator with no JavaScript gets the server's order — which every
	// screen chooses deliberately (spec §5.1).
	let sorting = $state<SortingState>([]);

	// How a sort direction reads and draws. Two lookups rather than two nested
	// ternaries in the markup, so a third state would be one edit in one shape.
	const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;
	const SORT_GLYPH = { asc: ArrowUp, desc: ArrowDown } as const;

	// Static strings, because Tailwind cannot see a class assembled at runtime
	// (the same reason `HIDE_BELOW` is a lookup rather than a template).
	// `dense` is A5's ledger row; at the console's current scale a `Badge` row
	// is ~36px, above the 32px floor A5 draws. The horizontal step is its own
	// lookup because the header uses it too, or the heads drift off their cells.
	const CELL_X = { default: 'px-4', dense: 'px-3' };
	const CELL_PADDING = { default: `${CELL_X.default} py-3`, dense: `${CELL_X.dense} py-1.5` };

	const table = createTable({
		features: TABLE_FEATURES,
		// Getters, not values: `$effect.pre` must observe the current rune data
		// rather than the value captured at construction.
		get columns() {
			return columnDefs;
		},
		get data() {
			// The cast widens `readonly Row[]` to `Row[]`, which table-core's
			// `data` demands. Safe because it never writes to the array: the row
			// model is built by mapping over it, and no feature enabled in
			// `TABLE_FEATURES` reorders or splices it in place.
			return rows as Row[];
		},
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
		getRowId: (row) => row.id,
		/**
		 * The caller's `searchText` is the filter, so the cell value is ignored.
		 * Trimming the query and lowercasing both sides is what the hand-rolled
		 * filter this replaced did, and four specs type a query and count rows.
		 */
		globalFilterFn: (row, _columnId, value) =>
			(searchText?.(row.original) ?? '').toLowerCase().includes(String(value).trim().toLowerCase()),
		/**
		 * Load-bearing since sorting arrived. Every sortable column carries an
		 * `accessorFn` too — its `sortValue` *is* the accessor — so table-core's own
		 * `!!column.accessorFn` gate no longer restricts eligibility to the first
		 * column by itself. This pins it there explicitly, so the filter runs once
		 * per row rather than once per accessor column per row for the same answer
		 * every time. The comment this replaced called it belt and braces, on the
		 * premise — true until phase 4 — that only the first column had an accessor.
		 */
		getColumnCanGlobalFilter: (column) => column.id === columns[0]?.key
	});

	let visible = $derived(table.getRowModel().rows);

	// The toggle column counts. Every `colspan` below is this rather than
	// `columns.length`, which was right only while the table had no column of
	// its own.
	let columnSpan = $derived(columns.length + (expand ? 1 : 0) + (actions ? 1 : 0));

	// One predicate for both placements, so a bar can never render in neither.
	let hasBar = $derived(Boolean(segments || searchText || aside));

	// Row-invariant, so it resolves once rather than once per row — the audit
	// log renders a hundred of them.
	let revealClass = $derived(expand ? 'sm:reveals-next:table-row max-sm:reveals-next:block' : '');

	// The record an action is about, for a screen reader: out of its row, a
	// column of "Review" is the same link over and over. A composed label rather
	// than a hidden span beside the text: whitespace between the two ends up in
	// the accessible name ("Open : …"). It starts with the visible text, so what
	// a person sees is still what they can say to voice control.
	const named = (item: RowAction) => (item.context ? `${item.label}: ${item.context}` : undefined);
</script>

<!-- A row's only action, drawn as itself. `secondary` for a button, never
     `primary`: A10 allows one filled button per page, and a column of them is a
     column of them. -->
{#snippet lone(item: RowAction)}
	{#if 'href' in item}
		{#if item.kind === 'button'}
			<Button
				href={item.href}
				size="sm"
				variant="secondary"
				data-testid={item.testId}
				aria-label={named(item)}
			>
				{item.label}
			</Button>
		{:else}
			<a
				href={item.href}
				data-testid={item.testId}
				aria-label={named(item)}
				class="inline-flex items-center gap-1 text-sm text-accent underline-offset-4 hover:underline"
			>
				{item.label}
				<ArrowRight size={14} aria-hidden="true" />
			</a>
		{/if}
	{:else if item.confirm}
		<ConfirmAction
			action={item.action}
			size="sm"
			testId={item.testId}
			label={item.label}
			sentence={item.confirm}
		>
			{#snippet fields()}
				{#each Object.entries(item.fields) as [name, value] (name)}
					<input type="hidden" {name} {value} />
				{/each}
			{/snippet}
		</ConfirmAction>
	{:else}
		<form method="POST" action={item.action} use:enhance={guardSubmit} class="inline">
			{#each Object.entries(item.fields) as [name, value] (name)}
				<input type="hidden" {name} {value} />
			{/each}
			<Button
				size="sm"
				variant={item.tone === 'danger' ? 'danger' : 'secondary'}
				data-testid={item.testId}
				aria-label={named(item)}
			>
				{item.label}
			</Button>
		</form>
	{/if}
{/snippet}

<!-- One entry of the `…` menu. `RowMenu` pads its direct children, so a form
     gives its padding to the button inside it, which then fills the entry. -->
{#snippet menuItem(item: RowAction)}
	{#if 'href' in item}
		<a href={item.href} data-testid={item.testId} aria-label={named(item)}>{item.label}</a>
	{:else if item.confirm}
		<!-- A disclosure inside the popover: the first press opens the sentence
		     and the confirming submit, so a stray click ends nothing. -->
		<details class="max-w-72 !p-0">
			<summary
				data-testid={item.testId}
				aria-label={named(item)}
				class="cursor-pointer list-none px-3 py-2 [&::-webkit-details-marker]:hidden {item.tone ===
				'danger'
					? 'text-danger'
					: ''}"
			>
				{item.label}
			</summary>
			<form
				method="POST"
				action={item.action}
				use:enhance={guardSubmit}
				class="grid gap-2 px-3 pb-2"
			>
				{#each Object.entries(item.fields) as [name, value] (name)}
					<input type="hidden" {name} {value} />
				{/each}
				<p class="text-ink-muted">{item.confirm}</p>
				<Button
					size="sm"
					variant="danger"
					class="justify-self-start"
					data-testid="{item.testId}-confirm"
				>
					{item.label}
				</Button>
			</form>
		</details>
	{:else}
		<form method="POST" action={item.action} use:enhance={guardSubmit} class="!p-0">
			{#each Object.entries(item.fields) as [name, value] (name)}
				<input type="hidden" {name} {value} />
			{/each}
			<button
				data-testid={item.testId}
				aria-label={named(item)}
				class="w-full cursor-pointer px-3 py-2 text-left {item.tone === 'danger'
					? 'text-danger'
					: ''}"
			>
				{item.label}
			</button>
		</form>
	{/if}
{/snippet}

{#snippet bar()}
	<div
		class="flex flex-wrap items-center gap-3 {aside ? 'border-b border-line px-3 py-2' : 'pb-3'}"
	>
		{#if segments}
			<SegmentedFilter {segments} active={activeSegment} testIdPrefix="{testIdPrefix}-segment" />
		{/if}
		{#if searchText}
			<Input
				data-testid="{testIdPrefix}-search"
				value={query}
				oninput={(event) => (query = event.currentTarget.value)}
				placeholder={m.admin_search()}
				class="w-64"
			/>
		{/if}
		<span class="text-sm text-ink-muted tabular">
			{m.admin_result_count({ count: visible.length, total: rows.length })}
		</span>
		{#if aside}<div class="ml-auto">{@render aside()}</div>{/if}
	</div>
{/snippet}

{#if rows.length === 0 && empty}
	{@render empty()}
{:else}
	{#if !aside && hasBar}
		{@render bar()}
	{/if}

	<!-- The radius lives on this wrapper, not on the table: `rounded` on a <table>
	     does not clip its children, which is why every list view had square corners
	     and a header background overrunning the curve. `overflow-x-auto` rather than
	     `-hidden`: both clip to the curve, but `auto` is the safety net when a
	     table outgrows its card — the audit log did at A9 width in German, because
	     its subject column is sized in `ch` and grew with the type scale; `hidden`
	     sliced it with no way to reach the rest. `relative`, so the headers'
	     visually hidden labels (absolutely positioned) are placed and clipped in
	     here: without it they hang off the page's right edge and the whole
	     document scrolls sideways on a phone. -->
	<div class="relative overflow-x-auto rounded-xl border border-line bg-panel">
		<!-- A1 draws the segments, the count and the way out on one line *inside* the
		     card, above the column heads. Same markup either way — only where it is
		     rendered changes, so the pills keep their test ids and their component. -->
		{#if aside && hasBar}
			{@render bar()}
		{/if}
		{#if rows.length === 0}
			<!-- An empty segment, or a list that passed no empty state of its own:
			     no header row over nothing. -->
			<EmptyState data-testid="{testIdPrefix}-none" message={m.admin_view_empty()} />
		{:else}
			<table class="w-full text-left text-sm {STACKED.block}">
				<thead class="bg-panel-muted {STACKED.head}">
					<tr>
						{#if expand}
							<!-- A5 gives the disclosure column no header: the chevron says what it
							     does, and a label over a 24px column would be the widest thing in
							     it. -->
							<th class="w-8 {CELL_X[density]} py-2.5">
								<span class="sr-only">{m.admin_row_details()}</span>
							</th>
						{/if}
						<!-- The caller's columns, exactly as the body row below iterates them.
						     TanStack owns the sort *state*, which is what `getColumn` fetches;
						     going through `getHeaderGroups()` instead meant mapping each header
						     id back to the column it came from, and two iteration sources for
						     one table whose only possible difference is a blank header. -->
						{#each columns as column (column.key)}
							{@const sortable = column.sortValue ? table.getColumn(column.key) : undefined}
							{@const sorted = sortable?.getIsSorted() ?? false}
							<th
								aria-sort={sorted ? ARIA_SORT[sorted] : sortable ? 'none' : undefined}
								class="{CELL_X[density]} py-2.5 text-sm font-medium text-ink-muted
									{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
							>
								{#if sortable}
									{@const Glyph = sorted ? SORT_GLYPH[sorted] : ArrowUpDown}
									<!-- The accessible name is the header text; the glyph is decoration,
									     and `aria-sort` on the cell above is what reports the state. -->
									<button
										type="button"
										data-testid="{testIdPrefix}-sort-{column.key}"
										onclick={sortable.getToggleSortingHandler()}
										class="inline-flex items-center gap-1 text-left"
									>
										{column.header}
										<Glyph size={12} aria-hidden="true" />
									</button>
								{:else if column.header}
									{column.header}
								{:else}
									<span class="sr-only">{m.admin_row_actions_header()}</span>
								{/if}
							</th>
						{/each}
						{#if actions}
							<!-- A1, A2 and A4 draw no heading over the action column; a table
							     still needs one for a screen reader to say what the cells are. -->
							<th class="{CELL_X[density]} py-2.5">
								<span class="sr-only">{m.admin_row_actions_header()}</span>
							</th>
						{/if}
					</tr>
				</thead>
				<tbody class={STACKED.block}>
					{#each visible as row (row.id)}
						<tr
							data-testid="{testIdPrefix}-{row.id}"
							class="border-t border-line hover:bg-panel-muted/60 {STACKED.row} {revealClass} {rowClass(
								row.original
							)}"
						>
							{#if expand}
								<td class="{CELL_PADDING[density]} {STACKED.lead}">
									<details data-testid="{testIdPrefix}-details-{row.id}">
										<summary
											class="cursor-pointer list-none text-ink-muted
												[&::-webkit-details-marker]:hidden"
										>
											<ChevronRight
												size={14}
												aria-hidden="true"
												class="inline shrink-0 transition-transform [[open]_&]:rotate-90"
											/>
											<span class="sr-only">{m.admin_row_details()}</span>
										</summary>
									</details>
								</td>
							{/if}
							{#each columns as column, index (column.key)}
								<td
									data-label={(index > 0 && column.header) || undefined}
									class="{CELL_PADDING[density]} align-middle text-ink
										{index === 0 ? STACKED.first : STACKED.rest}
										{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
								>
									{#if column.cell}{@render column.cell(row.original)}
									{:else if cell}{@render cell(row.original, column.key)}{/if}
								</td>
							{/each}
							{#if actions}
								{@const list = actions(row.original)}
								<td
									class="{CELL_PADDING[density]} text-right align-middle whitespace-nowrap
										{list.length > 1 ? STACKED.menu : list.length === 1 ? STACKED.action : 'max-sm:hidden'}"
								>
									{#if list.length === 1}
										{@render lone(list[0]!)}
									{:else if list.length > 1}
										<RowMenu testId="{testIdPrefix}-actions-{row.id}">
											{#each list as item (item.testId)}{@render menuItem(item)}{/each}
										</RowMenu>
									{/if}
								</td>
							{/if}
						</tr>
						{#if expand}
							<!-- Hidden until the row above is open. `display: none` rather than
							     `hidden`, so the rule that reveals it can set `table-row` — a
							     `<tr>` given `display: block` by a utility stops participating in
							     the table's column widths. -->
							<tr
								data-testid="{testIdPrefix}-{row.id}-expanded"
								class="hidden border-t border-line"
							>
								<td colspan={columnSpan} class="bg-panel-muted/40 px-3 py-2.5 {STACKED.block}">
									{@render expand(row.original)}
								</td>
							</tr>
						{/if}
						{#if problem && hasProblem(row.original)}
							<!-- `-problem`, not the row's own id: `DataTable` composes row ids as
							     `{testIdPrefix}-{row.id}` with no `-row-` segment, so reusing it
							     would make every existing row assertion a strict-mode violation
							     across four spec files. -->
							<tr
								data-testid="{testIdPrefix}-{row.id}-problem"
								class="border-t border-line {STACKED.block}"
							>
								<!-- `columns.length` counts hidden (`hideBelow`) columns too, so at a
								     narrow viewport this colspan can exceed the columns the row above
								     actually renders. Measured in Chromium (this repo's only e2e
								     target — no `devices`/`browserName` override in
								     playwright.config.ts): a `display:none` cell generates no
								     table-cell box, so it does not enter the table's column count,
								     and a colspan requesting more columns than the table has is
								     clamped to the table's real column count — no phantom column, and
								     this cell's rendered width matched the data row's exactly at both
								     3-of-5 and 5-of-5 visible columns. `columns.length` is already the
								     correct static upper bound; nothing to clamp by hand. -->
								<td colspan={columnSpan} class="px-3 py-2.5 {STACKED.block}">
									{@render problem(row.original)}
								</td>
							</tr>
						{/if}
					{:else}
						<tr class="border-t border-line {STACKED.block}">
							<!-- Same over-large-colspan question as the problem row above, and the
							     same measured answer: the browser clamps it to the table's real
							     (rendered) column count, so `columns.length` needs no adjustment
							     for `hideBelow`. -->
							<td colspan={columnSpan} class={STACKED.block}>
								<!-- Filtered-empty: there are rows and the search hid them all. The
								     header above stays, which is A10's point: it says the columns
								     still exist and the list is not broken. -->
								<p
									data-testid="{testIdPrefix}-no-matches"
									class="px-4 py-6 text-center text-base text-ink-muted"
								>
									{m.admin_no_matches({ query })}
									<button
										type="button"
										class="text-accent underline underline-offset-4"
										onclick={() => (query = '')}
									>
										{m.admin_clear_search()}
									</button>
								</p>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</div>
{/if}
