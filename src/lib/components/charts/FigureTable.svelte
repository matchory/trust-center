<script lang="ts" module>
	/** A chart's figures as text: the first cell of a row names it. */
	export type Figures = { head: readonly string[]; rows: readonly (readonly string[])[] };
</script>

<script lang="ts">
	let {
		label,
		figures,
		visible = false,
		'data-testid': testId
	}: {
		label: string;
		figures: Figures;
		/** Read by screen readers only, unless shown in place of the chart. */
		visible?: boolean;
		'data-testid'?: string;
	} = $props();
</script>

<div class={visible ? 'max-h-96 overflow-auto' : 'sr-only'} data-testid={testId}>
	<table class={visible ? 'w-full text-sm' : ''}>
		<caption class="sr-only">{label}</caption>
		<thead class={visible ? 'text-left text-xs text-ink-muted' : ''}>
			<tr class={visible ? 'border-b border-line' : ''}>
				{#each figures.head as name, index (index)}
					<th
						scope="col"
						class={visible ? `py-2 pr-4 font-medium ${index > 0 ? 'text-right' : ''}` : ''}
					>
						{name}
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each figures.rows as row, at (at)}
				<tr class={visible ? 'border-b border-line last:border-0' : ''}>
					{#each row as cell, index (index)}
						{#if index === 0}
							<th scope="row" class={visible ? 'py-1.5 pr-4 text-left font-normal' : ''}>{cell}</th>
						{:else}
							<td class={visible ? 'py-1.5 pr-4 text-right tabular' : ''}>{cell}</td>
						{/if}
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
</div>
