<script lang="ts">
	import type { ChartState } from 'layerchart';
	import { formatCount } from '#lib/format.ts';
	import ChartFrame from './ChartFrame.svelte';
	import type { Mark } from './MarkKeys.svelte';
	import { TONES } from './series';
	import ValueTable from './ValueTable.svelte';

	type Row = { key: string; label: string; value: number; note?: string | null };

	let {
		rows,
		locale,
		label,
		strong = false,
		onpick = null,
		'data-testid': testId
	}: {
		/** A row's note is drawn between it and the row above: a funnel's step rate. */
		rows: readonly Row[];
		locale: string;
		label: string;
		/** Figures a size up, where the list is the panel's headline. */
		strong?: boolean;
		onpick?: ((row: Row) => void) | null;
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

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let context: ChartState<any, any, any> | undefined = $state();
	let marks = $derived.by((): Mark[] => {
		const state = context;
		const scale = state?.yScale;
		if (!state || !scale || typeof scale.bandwidth !== 'function') return [];
		const band = scale.bandwidth();
		return rows.map((row) => ({
			key: row.key,
			label: `${row.label}: ${count(row.value)}`,
			left: 0,
			top: scale(row.key) ?? 0,
			width: state.width,
			height: band
		}));
	});

	const shown = (index: number | null) =>
		index === null ? context?.tooltip.hide() : context?.tooltip.show({ data: rows[index] });
</script>

<ChartFrame
	kind="rows"
	count={rows.length}
	class={onpick ? '[&_.lc-tooltip-rect]:cursor-pointer' : ''}
	{label}
	{marks}
	onmark={shown}
	onpick={onpick ? (index) => onpick(rows[index]!) : null}
	data-testid={testId}
	bind:width
	height={rows.length * band}
>
	{#snippet children({ BarChart, Text })}
		<BarChart
			bind:context
			tooltipContext={{
				onclick: (_, detail) => {
					const row = rows.find((entry) => entry.key === detail.data.key);
					if (row) onpick?.(row);
				}
			}}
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
	{/snippet}
</ChartFrame>
<ValueTable {rows} {locale} {label} />
