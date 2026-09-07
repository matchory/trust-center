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
