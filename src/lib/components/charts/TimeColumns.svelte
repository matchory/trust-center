<script lang="ts">
	import type { ChartState } from 'layerchart';
	import { BarChart } from 'layerchart/svg';
	import ChartFrame from './ChartFrame.svelte';
	import type { BucketUnit } from '#lib/time-buckets.ts';
	import ChartTable from './ChartTable.svelte';
	import { bandPadding, PLOT_PADDING, TONES, type Series, type SeriesRow } from './series';
	import { bucketLabel, timeChartProps } from './time';

	let {
		rows,
		series,
		unit,
		locale,
		label,
		diverging = false,
		timeAxis = true,
		onpick = null,
		context = $bindable(),
		'data-testid': testId
	}: {
		rows: readonly SeriesRow[];
		series: readonly Series[];
		unit: BucketUnit;
		locale: string;
		label: string;
		/** Series whose values are negative hang below the baseline. */
		diverging?: boolean;
		timeAxis?: boolean;
		onpick?: ((row: SeriesRow) => void) | null;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		context?: ChartState<any, any, any>;
		'data-testid'?: string;
	} = $props();

	let width = $state(0);
</script>

<ChartFrame
	kind="columns"
	count={rows.length}
	height={timeAxis ? 160 : 112}
	class={onpick ? '[&_.lc-tooltip-rect]:cursor-pointer' : ''}
	{label}
	data-testid={testId}
	bind:width
>
	<BarChart
		bind:context
		data={rows as SeriesRow[]}
		x="start"
		series={series.map(({ key, label, tone }) => ({ key, label, color: TONES[tone].color }))}
		seriesLayout={diverging ? 'stackDiverging' : 'stack'}
		stackPadding={series.length > 1 ? 2 : 0}
		bandPadding={bandPadding(width, rows.length)}
		padding={{ ...PLOT_PADDING, bottom: timeAxis ? 20 : 4 }}
		axis={timeAxis ? true : 'y'}
		tooltipContext={{ onclick: (_, detail) => onpick?.(detail.data) }}
		props={{
			bars: { radius: 3, strokeWidth: 0 },
			...timeChartProps(locale, (start: string, form) => bucketLabel(start, unit, locale, form))
		}}
	/>
</ChartFrame>
<ChartTable {rows} {series} {unit} {locale} {label} />
