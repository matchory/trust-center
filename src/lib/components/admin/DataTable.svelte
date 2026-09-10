<script lang="ts" generics="Row extends { id: string }">
	import { createTable } from '@tanstack/svelte-table';
	import { TABLE_FEATURES, HIDE_BELOW, type AdminColumn } from '$lib/admin/table';
	import SegmentedFilter from '$lib/components/ui/SegmentedFilter.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import { m } from '$lib/paraglide/messages.js';

	let {
		rows,
		columns,
		searchText = null,
		cell,
		testIdPrefix = 'row',
		segments = null,
		activeSegment = '',
		problem = null,
		hasProblem = () => true
	}: {
		rows: readonly Row[];
		columns: readonly AdminColumn[];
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
		cell: import('svelte').Snippet<[Row, string]>;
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
	} = $props();

	let query = $state('');

	// One column per caller column. The cell renderer is the caller's snippet,
	// so no `ColumnDef.cell` is needed here — TanStack owns the row model, the
	// caller owns the markup.
	//
	// Only the first column carries an accessor, and what it accesses is the
	// caller's `searchText` rather than a cell value: v9's
	// `column_getCanGlobalFilter` refuses a column with no `accessorFn`, so a
	// table of pure display columns would filter nothing and the search box
	// would silently stop working.
	let columnDefs = $derived(
		columns.map((column, index) => ({
			id: column.key,
			header: column.header,
			accessorFn: index === 0 && searchText ? (row: Row) => searchText(row) : undefined
		}))
	);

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
			}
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
		 * Belt and braces. Only the first column carries an `accessorFn` above, so
		 * table-core's own `!!column.accessorFn` gate already restricts eligibility
		 * to it — this pins that to the first column explicitly, so a later change
		 * to the column defs (an accessor added for sorting, say) cannot silently
		 * widen the predicate and run the filter once per column per row for the
		 * same answer every time.
		 */
		getColumnCanGlobalFilter: (column) => column.id === columns[0]?.key
	});

	let visible = $derived(table.getRowModel().rows);
</script>

{#if segments || searchText}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		{#if segments}
			<SegmentedFilter {segments} active={activeSegment} testIdPrefix="{testIdPrefix}-segment" />
		{/if}
		{#if searchText}
			<Input
				data-testid="{testIdPrefix}-search"
				bind:value={query}
				placeholder={m.admin_search()}
				class="w-64"
			/>
		{/if}
		<span class="text-sm text-ink-muted tabular">
			{m.admin_result_count({ count: visible.length, total: rows.length })}
		</span>
	</div>
{/if}

<!-- The radius lives on this wrapper, not on the table: `rounded` on a <table>
     does not clip its children, which is why every list view had square corners
     and a header background overrunning the curve. -->
<div class="overflow-hidden rounded-md border border-line bg-panel">
	<table class="w-full text-left text-sm">
		<thead class="bg-panel-muted">
			<tr>
				{#each columns as column (column.key)}
					<th
						class="px-3 py-2.5 text-xs tracking-[0.06em] text-ink-muted uppercase
							{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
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
						<td
							class="px-3 py-2.5 align-middle text-ink
								{column.hideBelow ? HIDE_BELOW[column.hideBelow] : ''}"
						>
							{@render cell(row.original, column.key)}
						</td>
					{/each}
				</tr>
				{#if problem && hasProblem(row.original)}
					<!-- `-problem`, not the row's own id: `DataTable` composes row ids as
					     `{testIdPrefix}-{row.id}` with no `-row-` segment, so reusing it
					     would make every existing row assertion a strict-mode violation
					     across four spec files. -->
					<tr data-testid="{testIdPrefix}-{row.id}-problem" class="border-t border-line">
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
						<td colspan={columns.length} class="px-3 py-2.5">{@render problem(row.original)}</td>
					</tr>
				{/if}
			{:else}
				<tr class="border-t border-line">
					<!-- Same over-large-colspan question as the problem row above, and the
					     same measured answer: the browser clamps it to the table's real
					     (rendered) column count, so `columns.length` needs no adjustment
					     for `hideBelow`. -->
					<td colspan={columns.length}>
						{#if rows.length > 0}
							<!-- Filtered-empty. The header above stays, which is A10's
							     point: it says the columns still exist and the list is not
							     broken. -->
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
						{:else}
							<EmptyState message={m.admin_no_entries()} />
						{/if}
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>
