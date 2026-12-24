<script lang="ts">
	import { BarChart, Text } from 'layerchart/svg';
	import { formatCount } from '#lib/format.ts';
	import ChartFrame from './ChartFrame.svelte';
	import { TONES } from './series';
	import ValueTable from './ValueTable.svelte';

	type Row = { key: string; label: string; value: number; note?: string | null };

	let {
		rows,
		locale,
		label,
		strong = false,
		'data-testid': testId
	}: {
		/** A row's note is drawn between it and the row above: a funnel's step rate. */
		rows: readonly Row[];
		locale: string;
		label: string;
		/** Figures a size up, where the list is the panel's headline. */
		strong?: boolean;
		'data-testid'?: string;
	} = $props();

	const BAR = 8;
	const NAME = 24;
	const GAP = 10;
	const NOTE = 26;

	let noted = $derived(rows.some((row) => row.note));
	let band = $derived(NAME + BAR + GAP + (noted ? NOTE : 0));
	let width = $state(0);
	const count = (value: number) => formatCount(value, locale);
</script>

<ChartFrame
	kind="rows"
	count={rows.length}
	{label}
	data-testid={testId}
	bind:width
	height={rows.length * band}
>
	<BarChart
		data={rows as Row[]}
		y="key"
		orientation="horizontal"
		series={[{ key: 'value', label, color: TONES.accent.color }]}
		bandPadding={0}
		padding={0}
		axis={false}
		grid={false}
		rule={false}
		props={{
			bars: {
				radius: 4,
				rounded: 'all',
				strokeWidth: 0,
				insets: { top: NAME, bottom: band - NAME - BAR }
			},
			tooltip: {
				header: { format: (key: string) => rows.find((row) => row.key === key)?.label ?? key },
				item: { format: count }
			}
		}}
	>
		{#snippet aboveMarks({ context })}
			{#each rows as row (row.key)}
				{@const top = context.yScale(row.key) ?? 0}
				{#if row.note}
					<Text x={12} y={top - 12} value={row.note} class="fill-ink-muted text-sm" />
				{/if}
				<Text
					x={0}
					y={top + 14}
					value={row.label}
					truncate={{ maxWidth: Math.max(0, width - 64) }}
					class="fill-ink text-sm"
				/>
				<Text
					x={width}
					y={top + 14}
					value={count(row.value)}
					textAnchor="end"
					class="fill-ink tabular {strong ? 'text-lg' : 'text-sm'}"
				/>
			{/each}
		{/snippet}
	</BarChart>
</ChartFrame>
<ValueTable {rows} {locale} {label} />
