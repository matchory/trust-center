<script lang="ts">
	import type { BucketUnit } from '#lib/time-buckets.ts';
	import FigureTable from './FigureTable.svelte';
	import type { Series, SeriesRow } from './series';
	import { seriesFigures } from './time';

	let {
		rows,
		series,
		unit,
		locale,
		label
	}: {
		rows: readonly SeriesRow[];
		series: readonly Series[];
		unit: BucketUnit;
		locale: string;
		label: string;
	} = $props();
</script>

<FigureTable {label} figures={seriesFigures(rows, series, unit, locale)} />
