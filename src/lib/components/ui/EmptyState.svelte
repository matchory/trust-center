<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import type { Component } from 'svelte';

	// `children` is omitted: Svelte declares it non-nullable, which the optional snippet contradicts.
	let {
		message = null,
		icon = null,
		title = null,
		children = null,
		...rest
	}: {
		message?: string | null;
		icon?: Component | null;
		title?: string | null;
		children?: import('svelte').Snippet | null;
	} & Omit<HTMLAttributes<HTMLDivElement>, 'children'> = $props();
</script>

<div {...rest} class="grid justify-items-center gap-3 px-4 py-10 text-center">
	{#if icon}
		{@const Glyph = icon}
		<Glyph size={24} class="text-ink-muted" aria-hidden="true" />
	{/if}
	{#if title}<p class="text-lg text-ink">{title}</p>{/if}
	{#if message}<p class="max-w-sm text-base text-ink-muted">{message}</p>{/if}
	{#if children}{@render children()}{/if}
</div>
