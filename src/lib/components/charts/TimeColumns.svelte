<script lang="ts">
	import { BarChart } from 'layerchart/svg';
	import { formatCount } from '#lib/format.ts';
	import type { BucketCount, BucketUnit } from '#lib/time-buckets.ts';
	import { bucketLabel } from './time';

	let {
		buckets,
		unit,
		locale,
		valueLabel,
		label,
		onpick = null,
		'data-testid': testId
	}: {
		buckets: readonly BucketCount[];
		unit: BucketUnit;
		locale: string;
		valueLabel: string;
		label: string;
		onpick?: ((bucket: BucketCount) => void) | null;
		'data-testid'?: string;
	} = $props();
</script>

<div
	class="h-36 {onpick ? '[&_.lc-tooltip-rect]:cursor-pointer' : ''}"
	role="img"
	aria-label={label}
	data-testid={testId}
>
	<BarChart
		data={buckets}
		x="start"
		y="count"
		series={[{ key: 'count', label: valueLabel }]}
		bandPadding={0.2}
		padding={{ top: 8, right: 4, bottom: 20, left: 28 }}
		tooltipContext={{ onclick: (_, detail) => onpick?.(detail.data) }}
		props={{
			bars: { radius: 2, strokeWidth: 0 },
			xAxis: {
				format: (start: string) => bucketLabel(start, unit, locale, 'axis'),
				tickSpacing: 80
			},
			yAxis: { ticks: 3, format: (value: number) => formatCount(value, locale) },
			tooltip: {
				header: { format: (start: string) => bucketLabel(start, unit, locale, 'full') }
			}
		}}
	/>
</div>
