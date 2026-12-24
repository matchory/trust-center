<script lang="ts">
	import { formatCount } from '#lib/format.ts';

	let {
		rows,
		locale,
		label
	}: {
		rows: readonly { label: string; value: number; note?: string | null }[];
		locale: string;
		label: string;
	} = $props();
</script>

<div class="sr-only">
	<table>
		<caption>{label}</caption>
		<tbody>
			{#each rows as row, index (index)}
				<tr>
					<th scope="row">{row.label}</th>
					<td>{formatCount(row.value, locale)}</td>
					{#if row.note}<td>{row.note}</td>{/if}
				</tr>
			{/each}
		</tbody>
	</table>
</div>
