<script lang="ts">
	import { BarChart } from 'layerchart/svg';
	import { formatCount } from '#lib/format.ts';

	type Row = { label: string; value: number };

	let {
		rows,
		locale,
		valueLabel,
		label,
		'data-testid': testId
	}: {
		rows: readonly Row[];
		locale: string;
		valueLabel: string;
		label: string;
		'data-testid'?: string;
	} = $props();

	const ROW = 32;
</script>

<div role="img" aria-label={label} data-testid={testId}>
	<BarChart
		data={rows}
		x="value"
		y="label"
		orientation="horizontal"
		height={rows.length * ROW + 8}
		series={[{ key: 'value', label: valueLabel }]}
		bandPadding={0.35}
		padding={{ top: 4, right: 40, bottom: 4, left: 112 }}
		grid={false}
		rule={false}
		axis="y"
		labels={{ placement: 'outside', format: (value: number) => formatCount(value, locale) }}
		props={{
			bars: { radius: 3, strokeWidth: 0 },
			yAxis: { tickLength: 0 }
		}}
	/>
</div>
