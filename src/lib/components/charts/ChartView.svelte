<script lang="ts">
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import FigureTable, { type Figures } from './FigureTable.svelte';

	let {
		label,
		figures,
		csv = null,
		toggle = true,
		'data-testid': testId,
		children
	}: {
		label: string;
		figures: Figures;
		/** Where the same rows are served as a file. */
		csv?: string | null;
		/** False where what is drawn is a table already. */
		toggle?: boolean;
		'data-testid': string;
		children: Snippet;
	} = $props();

	let tabled = $state(false);
	const LINK = 'cursor-pointer rounded-xs underline underline-offset-4 hover:text-ink';
</script>

<div class="grid gap-3 [&>*]:min-w-0" data-testid={testId}>
	{#if tabled}
		<FigureTable {label} {figures} visible data-testid="{testId}-table" />
	{:else}
		{@render children()}
	{/if}

	<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-ink-muted">
		{#if toggle}
			<button
				type="button"
				class={LINK}
				aria-pressed={tabled}
				data-testid="{testId}-toggle"
				onclick={() => (tabled = !tabled)}
			>
				{tabled ? m.admin_chart_show_chart() : m.admin_chart_show_table()}
			</button>
		{/if}
		{#if csv}
			<a href={csv} download class={LINK} data-testid="{testId}-csv">{m.admin_chart_csv()}</a>
		{/if}
	</div>
</div>
