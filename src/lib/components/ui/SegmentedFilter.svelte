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

<div
	{...rest}
	class="inline-flex items-center gap-1 rounded-full border border-line bg-panel p-1{className
		? ` ${className}`
		: ''}"
>
	{#each segments as segment (segment.value)}
		{@const selected = segment.value === active}
		<a
			href={segment.href}
			data-testid="{testIdPrefix}-{segment.value}"
			aria-current={selected ? 'true' : undefined}
			class="flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium
				{selected ? 'bg-accent text-accent-ink' : 'text-ink-muted hover:bg-panel-muted'}"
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
