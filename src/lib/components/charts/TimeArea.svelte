<script lang="ts">
	import type { ChartGroupState, ChartState } from 'layerchart';
	import ChartFrame from './ChartFrame.svelte';
	import { nextBucket, type BucketUnit } from '#lib/time-buckets.ts';
	import { gentle } from './curve';
	import ChartTable from './ChartTable.svelte';
	import { bandPadding, PLOT_PADDING, TONES, type Series, type SeriesRow } from './series';
	import type { Mark } from './MarkKeys.svelte';
	import { bucketLabel, seriesSentence, TICK_SPACING, timeChartProps } from './time';

	let {
		rows,
		series,
		unit,
		locale,
		label,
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
		timeAxis?: boolean;
		onpick?: ((row: SeriesRow) => void) | null;
		group?: ChartGroupState;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		context?: ChartState<any, any, any>;
		'data-testid'?: string;
	} = $props();

	let dated = $derived(rows.map((row) => ({ ...row, at: new Date(row.start) })));
	let width = $state(0);
	// Where a band scale of this padding puts its centres, so a point sits over its column in a
	// TimeColumns of the same width.
	let domain = $derived.by(() => {
		const first = dated[0]?.at;
		if (!first) return undefined;
		const step = nextBucket(first, unit).getTime() - first.getTime();
		const lead = 0.5 + bandPadding(width, dated.length) / 2;
		return [
			new Date(first.getTime() - lead * step),
			new Date(first.getTime() + (dated.length - 1 + lead) * step)
		];
	});
	// The time scale's own ticks fall on local midnight, not on the points.
	let ticks = $derived.by(() => {
		const fit = Math.round((width - PLOT_PADDING.left - PLOT_PADDING.right) / TICK_SPACING);
		const step = Math.ceil(dated.length / Math.max(1, fit));
		return dated.filter((_, index) => index % step === 0).map((row) => row.at);
	});
	let shared = $derived(
		timeChartProps(locale, (at: Date, form) => bucketLabel(at.toISOString(), unit, locale, form))
	);

	let marks = $derived.by((): Mark[] => {
		const state = context;
		const scale = state?.xScale;
		if (!state || !scale || dated.length === 0) return [];
		const step = dated.length > 1 ? scale(dated[1]!.at) - scale(dated[0]!.at) : state.width;
		return dated.map((row, index) => ({
			key: row.start,
			label: seriesSentence(rows[index]!, series, unit, locale),
			left: (state.padding.left ?? 0) + scale(row.at) - step / 2,
			top: state.padding.top ?? 0,
			width: step,
			height: state.height
		}));
	});

	const shown = (index: number | null) =>
		index === null ? context?.tooltip.hide() : context?.tooltip.show({ data: dated[index] });
</script>

<ChartFrame
	kind="area"
	height={timeAxis ? 160 : 112}
	class={onpick ? '[&_.lc-tooltip-rect]:cursor-pointer' : ''}
	{label}
	{marks}
	onmark={shown}
	onpick={onpick ? (index) => onpick(rows[index]!) : null}
	data-testid={testId}
	bind:width
>
	{#snippet children({ AreaChart })}
		<AreaChart
			bind:context
			{group}
			data={dated}
			x="at"
			series={series.map(({ key, label, tone }) => ({ key, label, color: TONES[tone].color }))}
			seriesLayout="stack"
			xDomain={domain}
			padding={{ ...PLOT_PADDING, bottom: timeAxis ? 20 : 4 }}
			axis={timeAxis ? true : 'y'}
			tooltipContext={{ onclick: (_, detail) => onpick?.(detail.data) }}
			props={{
				area: { curve: gentle, fillOpacity: 0.25, line: { strokeWidth: 2 } },
				...shared,
				xAxis: { ...shared.xAxis, ticks }
			}}
		/>
	{/snippet}
</ChartFrame>
<ChartTable {rows} {series} {unit} {locale} {label} />
