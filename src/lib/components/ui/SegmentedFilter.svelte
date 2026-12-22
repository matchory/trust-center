<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		segments,
		active,
		testIdPrefix = 'segment',
		class: className = '',
		...rest
	}: {
		segments: readonly { value: string; label: string; count?: number | null; href: string }[];
		active: string;
		testIdPrefix?: string;
	} & HTMLAttributes<HTMLDivElement> = $props();
</script>

<!-- The scroller clips what is outside it, so the focus ring is drawn inside the pill. -->
<div
	{...rest}
	class="inline-flex h-9 max-w-full items-stretch gap-1 overflow-x-auto rounded-full border border-line bg-panel p-0.5{className
		? ` ${className}`
		: ''}"
>
	{#each segments as segment (segment.value)}
		{@const selected = segment.value === active}
		<a
			href={segment.href}
			data-testid="{testIdPrefix}-{segment.value}"
			aria-current={selected ? 'true' : undefined}
			class="flex items-center gap-1.5 rounded-full px-3.5 text-base font-medium whitespace-nowrap focus-visible:outline-offset-[-4px]
				{selected
				? 'bg-accent text-accent-ink focus-visible:outline-accent-ink'
				: 'text-ink-muted hover:bg-panel-muted'}"
		>
			{segment.label}
			{#if segment.count !== null && segment.count !== undefined}
				<!-- Full opacity: `/80` on the accent is below 4.5:1. -->
				<span class="tabular {selected ? 'text-accent-ink' : 'text-ink-muted'}">
					{segment.count}
				</span>
			{/if}
		</a>
	{/each}
</div>
