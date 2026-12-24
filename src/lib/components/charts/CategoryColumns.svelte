<script lang="ts">
	import { BarChart } from 'layerchart/svg';
	import { formatCount } from '#lib/format.ts';
	import ChartFrame from './ChartFrame.svelte';
	import { bandPadding, TONES } from './series';
	import ValueTable from './ValueTable.svelte';

	let {
		columns,
		locale,
		label,
		'data-testid': testId
	}: {
		columns: readonly { label: string; value: number }[];
		locale: string;
		label: string;
		'data-testid'?: string;
	} = $props();

	const PADDING = { top: 20, right: 0, bottom: 24, left: 0 };
	let width = $state(0);
	const count = (value: number) => formatCount(value, locale);
</script>

<ChartFrame
	kind="columns"
	count={columns.length}
	height={176}
	{label}
	data-testid={testId}
	bind:width
>
	<BarChart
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
			xAxis: { tickLength: 6, tickMarks: false, classes: { tickLabel: 'fill-ink-muted text-xs' } },
			tooltip: { item: { format: count } }
		}}
	/>
</ChartFrame>
<ValueTable rows={columns} {locale} {label} />
