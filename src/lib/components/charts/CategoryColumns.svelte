<script lang="ts">
	import type { ChartState } from 'layerchart';
	import { formatCount } from '#lib/format.ts';
	import ChartFrame from './ChartFrame.svelte';
	import type { Mark } from './MarkKeys.svelte';
	import { bandPadding, TONES } from './series';
	import ValueTable from './ValueTable.svelte';

	let {
		columns,
		locale,
		label,
		onpick = null,
		'data-testid': testId
	}: {
		columns: readonly { label: string; value: number }[];
		locale: string;
		label: string;
		onpick?: ((index: number) => void) | null;
		'data-testid'?: string;
	} = $props();

	const PADDING = { top: 20, right: 0, bottom: 24, left: 0 };
	let width = $state(0);
	const count = (value: number) => formatCount(value, locale);

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let context: ChartState<any, any, any> | undefined = $state();
	let marks = $derived.by((): Mark[] => {
		const state = context;
		const scale = state?.xScale;
		if (!state || !scale || typeof scale.bandwidth !== 'function') return [];
		const band = scale.bandwidth();
		return columns.map((column) => ({
			key: column.label,
			label: `${column.label}: ${count(column.value)}`,
			left: (state.padding.left ?? 0) + (scale(column.label) ?? 0),
			top: state.padding.top ?? 0,
			width: band,
			height: state.height
		}));
	});

	const shown = (index: number | null) =>
		index === null ? context?.tooltip.hide() : context?.tooltip.show({ data: columns[index] });
</script>

<ChartFrame
	kind="columns"
	count={columns.length}
	height={176}
	class={onpick ? '[&_.lc-tooltip-rect]:cursor-pointer' : ''}
	{label}
	{marks}
	onmark={shown}
	{onpick}
	data-testid={testId}
	bind:width
>
	{#snippet children({ BarChart })}
		<BarChart
			bind:context
			tooltipContext={{
				onclick: (_, detail) =>
					onpick?.(columns.findIndex((column) => column.label === detail.data.label))
			}}
			data={columns as { label: string; value: number }[]}
			x="label"
			series={[{ key: 'value', label, color: TONES.accent.color }]}
			bandPadding={bandPadding(width, columns.length, PADDING)}
			padding={PADDING}
			axis="x"
			grid={false}
			labels={{ placement: 'outside', format: count, class: 'fill-ink text-sm tabular' }}
			props={{
				bars: { radius: 4, strokeWidth: 0 },
				xAxis: {
					tickLength: 6,
					tickMarks: false,
					classes: { tickLabel: 'fill-ink-muted text-xs' }
				},
				tooltip: { item: { format: count } }
			}}
		/>
	{/snippet}
</ChartFrame>
<ValueTable rows={columns} {locale} {label} />
