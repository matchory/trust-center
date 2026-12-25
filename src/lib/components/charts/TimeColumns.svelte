<script lang="ts">
	import type { ChartGroupState, ChartState } from 'layerchart';
	import ChartFrame from './ChartFrame.svelte';
	import type { BucketUnit } from '#lib/time-buckets.ts';
	import ChartTable from './ChartTable.svelte';
	import { bandPadding, PLOT_PADDING, TONES, type Series, type SeriesRow } from './series';
	import type { Mark } from './MarkKeys.svelte';
	import { bucketLabel, seriesSentence, timeChartProps } from './time';

	let {
		rows,
		series,
		unit,
		locale,
		label,
		diverging = false,
		timeAxis = true,
		onpick = null,
		group,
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
		group?: ChartGroupState;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		context?: ChartState<any, any, any>;
		'data-testid'?: string;
	} = $props();

	let width = $state(0);

	let marks = $derived.by((): Mark[] => {
		const state = context;
		const scale = state?.xScale;
		if (!state || !scale || typeof scale.bandwidth !== 'function') return [];
		const band = scale.bandwidth();
		return rows.map((row) => ({
			key: row.start,
			label: seriesSentence(row, series, unit, locale),
			left: (state.padding.left ?? 0) + (scale(row.start) ?? 0),
			top: state.padding.top ?? 0,
			width: band,
			height: state.height
		}));
	});

	const shown = (index: number | null) =>
		index === null ? context?.tooltip.hide() : context?.tooltip.show({ data: rows[index] });
</script>

<ChartFrame
	kind="columns"
	count={rows.length}
	height={timeAxis ? 160 : 112}
	class={onpick ? '[&_.lc-tooltip-rect]:cursor-pointer' : ''}
	{label}
	{marks}
	onmark={shown}
	onpick={onpick ? (index) => onpick(rows[index]!) : null}
	data-testid={testId}
	bind:width
>
	{#snippet children({ BarChart })}
		<BarChart
			bind:context
			{group}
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
	{/snippet}
</ChartFrame>
<ChartTable {rows} {series} {unit} {locale} {label} />
