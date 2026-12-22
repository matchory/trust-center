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
		searchText?: ((row: Row) => string) | null;
		// `NoInfer` on `columns`: as a second inference site it makes svelte-check resolve `Row` to
		// `never`.
		cell?: import('svelte').Snippet<[Row, string]> | null;
		testIdPrefix?: string;
		segments?:
			readonly { value: string; label: string; count?: number | null; href: string }[] | null;
		activeSegment?: string;
		problem?: import('svelte').Snippet<[Row]> | null;
		/** A snippet cannot be asked whether it renders anything. */
		hasProblem?: (row: Row) => boolean;
		/** A `<details>` whose panel CSS reveals (`reveals-next`), so it opens without JavaScript. */
		expand?: import('svelte').Snippet<[Row]> | null;
		aside?: import('svelte').Snippet | null;
		rowClass?: (row: Row) => string;
		density?: 'default' | 'dense';
		actions?: ((row: Row) => readonly RowAction[]) | null;
		/** Also replaces the bar, so a segmented list passes it only when every segment is empty. */
		empty?: import('svelte').Snippet | null;
	} = $props();

	let query = $state('');

	let columnDefs = $derived(columnDefsFrom(columns, searchText));

	let sorting = $state<SortingState>([]);

	const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;
	const SORT_GLYPH = { asc: ArrowUp, desc: ArrowDown } as const;

	const CELL_X = { default: 'px-4', dense: 'px-3' };
	const CELL_PADDING = { default: `${CELL_X.default} py-3`, dense: `${CELL_X.dense} py-1.5` };

	const table = createTable({
		features: TABLE_FEATURES,
		// Getters, so `$effect.pre` sees the current rune data.
		get columns() {
			return columnDefs;
		},
		get data() {
			// Safe: table-core never writes to `data`.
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
		// Without this `setSorting` does nothing: table-core returns early.
		onSortingChange: (updater) => {
			sorting = typeof updater === 'function' ? updater(sorting) : updater;
		},
		getRowId: (row) => row.id,
		globalFilterFn: (row, _columnId, value) =>
			(searchText?.(row.original) ?? '').toLowerCase().includes(String(value).trim().toLowerCase()),
		/** Sortable columns have accessors too; pinned so the filter runs once per row. */
		getColumnCanGlobalFilter: (column) => column.id === columns[0]?.key
	});

	let visible = $derived(table.getRowModel().rows);

	// Counts columns `hideBelow` hides too: the browser clamps an oversized colspan.
	let columnSpan = $derived(columns.length + (expand ? 1 : 0) + (actions ? 1 : 0));

	let hasBar = $derived(Boolean(segments || searchText || aside));

	let revealClass = $derived(expand ? 'sm:reveals-next:table-row max-sm:reveals-next:block' : '');

	// One label, not a hidden span: whitespace between the two would end up in the name.
	const named = (item: RowAction) => (item.context ? `${item.label}: ${item.context}` : undefined);
</script>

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

{#snippet menuItem(item: RowAction)}
	{#if 'href' in item}
		<a href={item.href} data-testid={item.testId} aria-label={named(item)}>{item.label}</a>
	{:else if item.confirm}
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

	<!-- `relative` contains the headers' `sr-only` labels, which would otherwise widen the
	     page on a phone. -->
	<div class="relative overflow-x-auto rounded-xl border border-line bg-panel">
		{#if aside && hasBar}
			{@render bar()}
		{/if}
		{#if rows.length === 0}
			<EmptyState data-testid="{testIdPrefix}-none" message={m.admin_view_empty()} />
		{:else}
			<table class="w-full text-left text-sm {STACKED.block}">
				<thead class="bg-panel-muted {STACKED.head}">
					<tr>
						{#if expand}
							<th class="w-8 {CELL_X[density]} py-2.5">
								<span class="sr-only">{m.admin_row_details()}</span>
							</th>
						{/if}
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
								{@const menu = list.length > 1 || list.some((item) => 'confirm' in item)}
								<td
									class="{CELL_PADDING[density]} text-right align-middle whitespace-nowrap
										{menu ? STACKED.menu : list.length === 1 ? STACKED.action : 'max-sm:hidden'}"
								>
									{#if menu}
										<RowMenu testId="{testIdPrefix}-actions-{row.id}">
											{#each list as item (item.testId)}{@render menuItem(item)}{/each}
										</RowMenu>
									{:else if list.length === 1}
										{@render lone(list[0]!)}
									{/if}
								</td>
							{/if}
						</tr>
						{#if expand}
							<!-- The class, not the attribute: the rule that reveals the row sets `table-row`. -->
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
							<tr
								data-testid="{testIdPrefix}-{row.id}-problem"
								class="border-t border-line {STACKED.block}"
							>
								<td colspan={columnSpan} class="px-3 py-2.5 {STACKED.block}">
									{@render problem(row.original)}
								</td>
							</tr>
						{/if}
					{:else}
						<tr class="border-t border-line {STACKED.block}">
							<td colspan={columnSpan} class={STACKED.block}>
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
