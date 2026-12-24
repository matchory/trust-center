<script lang="ts">
	import { formatCount } from '#lib/format.ts';
	import type { BucketUnit } from '#lib/time-buckets.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { Series, SeriesRow } from './series';
	import { bucketLabel } from './time';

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

<div class="sr-only">
	<table>
		<caption>{label}</caption>
		<thead>
			<tr>
				<th scope="col">{m.admin_insights_table_period()}</th>
				{#each series as entry (entry.key)}<th scope="col">{entry.label}</th>{/each}
			</tr>
		</thead>
		<tbody>
			{#each rows as row (row.start)}
				<tr>
					<th scope="row">{bucketLabel(row.start, unit, locale, 'full')}</th>
					{#each series as entry (entry.key)}
						<td>{formatCount(Math.abs(Number(row[entry.key])), locale)}</td>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
</div>
