<script lang="ts">
	import type { BucketUnit } from '#lib/time-buckets.ts';
	import ChartFrame from './ChartFrame.svelte';
	import { gentle } from './curve';
	import { TONES } from './series';
	import { bucketLabel, timeChartProps } from './time';

	let {
		rows,
		unit,
		locale,
		label
	}: {
		rows: readonly { start: string; value: number }[];
		unit: BucketUnit;
		locale: string;
		label: string;
	} = $props();

	let dated = $derived(rows.map((row) => ({ ...row, at: new Date(row.start) })));
</script>

<ChartFrame kind="spark" height={48} {label}>
	{#snippet children({ AreaChart })}
		<AreaChart
			data={dated}
			x="at"
			series={[{ key: 'value', label, color: TONES.accent.color }]}
			axis={false}
			grid={false}
			rule={false}
			padding={{ top: 4, right: 0, bottom: 0, left: 0 }}
			props={{
				area: { curve: gentle, fillOpacity: 0.1, line: { strokeWidth: 1.5 } },
				...timeChartProps(locale, (at: Date, form) =>
					bucketLabel(at.toISOString(), unit, locale, form)
				)
			}}
		/>
	{/snippet}
</ChartFrame>
