<script lang="ts">
	import type { ChartState } from 'layerchart';
	import { TONES, type Tone } from './series';

	let {
		items,
		context = null
	}: {
		items: readonly { key?: string; label: string; tone: Tone; value?: string }[];
		/** The chart whose series these are: pointing at an item highlights it, selecting one isolates it. */
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		context?: ChartState<any, any, any> | null;
	} = $props();

	const ITEM = 'flex items-center gap-1.5';
</script>

{#snippet body(item: (typeof items)[number])}
	<span class="size-2.5 shrink-0 rounded-xs {TONES[item.tone].swatch}" aria-hidden="true"></span>
	{item.label}
	{#if item.value}<span class="text-ink tabular">{item.value}</span>{/if}
{/snippet}

<ul class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
	{#each items as item (item.label)}
		<li>
			{#if context && item.key}
				{@const key = item.key}
				<button
					type="button"
					class="{ITEM} cursor-pointer rounded-xs {context.series.isVisible(key)
						? ''
						: 'opacity-40'}"
					aria-pressed={context.series.selectedKeys.isSelected(key)}
					onpointerenter={() => (context.series.highlightKey = key)}
					onpointerleave={() => (context.series.highlightKey = null)}
					onclick={() => context.series.selectedKeys.toggle(key)}
				>
					{@render body(item)}
				</button>
			{:else}
				<span class={ITEM}>{@render body(item)}</span>
			{/if}
		</li>
	{/each}
</ul>
