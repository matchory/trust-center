<script lang="ts">
	export type ChartKind = 'spark' | 'area' | 'columns' | 'rows' | 'cells';

	let { kind, count = 12 }: { kind: ChartKind; count?: number } = $props();

	const WAVE = 'M0,70 C10,70 14,48 24,52 S40,74 52,58 S66,30 76,40 S92,34 100,30 L100,100 L0,100 Z';
	const HEIGHTS = [30, 45, 25, 60, 40, 75, 50, 35, 65, 45, 85, 55];
	const WIDTHS = [92, 70, 58, 44, 30, 22, 16, 12, 10, 8];
	const index = (length: number) => Array.from({ length }, (_, at) => at);
</script>

<svg
	class="size-full animate-pulse fill-panel-muted"
	viewBox={kind === 'rows' ? `0 0 100 ${count}` : kind === 'cells' ? '0 0 24 7' : '0 0 100 100'}
	preserveAspectRatio="none"
	aria-hidden="true"
	data-testid="chart-placeholder"
>
	{#if kind === 'spark' || kind === 'area'}
		<path d={WAVE} />
	{:else if kind === 'columns'}
		{#each index(count) as at (at)}
			{@const height = HEIGHTS[at % HEIGHTS.length]!}
			<rect x={((at + 0.25) * 100) / count} y={100 - height} width={50 / count} {height} />
		{/each}
	{:else if kind === 'rows'}
		{#each index(count) as at (at)}
			<rect x="0" y={at + 0.2} width="28" height="0.18" />
			<rect x="0" y={at + 0.55} width={WIDTHS[at % WIDTHS.length]} height="0.18" />
		{/each}
	{:else}
		{#each index(7) as row (row)}
			{#each index(24) as hour (hour)}
				<rect x={hour + 0.06} y={row + 0.06} width="0.88" height="0.88" />
			{/each}
		{/each}
	{/if}
</svg>
