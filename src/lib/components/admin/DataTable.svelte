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
		/** The searchable text for a row. Filtering is client-side: a trust
		 * center has tens of entries, and the whole list is already in the
		 * payload. */
		searchText: (row: Row) => string;
		cell: import('svelte').Snippet<[Row, string]>;
		testIdPrefix?: string;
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
			accessorFn: index === 0 ? (row: Row) => searchText(row) : undefined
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
			searchText(row.original).toLowerCase().includes(String(value).trim().toLowerCase()),
		/**
		 * Only the first column is eligible: without this the predicate runs once
		 * per column per row and returns the same answer every time.
		 */
		getColumnCanGlobalFilter: (column) => column.id === columns[0]?.key
	});

	let visible = $derived(table.getRowModel().rows);
</script>

<div class="flex items-center gap-3 pb-3">
	<Input
		data-testid="{testIdPrefix}-search"
		bind:value={query}
		placeholder={m.admin_search()}
		class="w-64"
	/>
	<span class="text-sm text-ink-muted tabular">
		{m.admin_result_count({ count: visible.length, total: rows.length })}
	</span>
</div>

<!-- The radius lives on this wrapper, not on the table: `rounded` on a <table>
     does not clip its children, which is why every list view had square corners
     and a header background overrunning the curve. -->
<div class="overflow-hidden rounded-md border border-line bg-panel">
	<table class="w-full text-left text-sm">
		<thead class="bg-panel-muted">
			<tr>
				{#each columns as column (column.key)}
					<th class="px-3 py-2.5 text-xs tracking-[0.06em] text-ink-muted uppercase">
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
						<td class="px-3 py-2.5 align-middle text-ink">
							{@render cell(row.original, column.key)}
						</td>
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
