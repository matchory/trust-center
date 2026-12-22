<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import type { Component } from 'svelte';

	let {
		tone = 'neutral',
		icon = null,
		dot = false,
		class: className = '',
		children,
		...rest
	}: {
		tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
		icon?: Component | null;
		dot?: boolean;
		children: import('svelte').Snippet;
	} & HTMLAttributes<HTMLSpanElement> = $props();

	const TONE = {
		neutral: 'bg-panel-muted text-ink-muted',
		ok: 'bg-ok-surface text-ok',
		warn: 'bg-warn-surface text-warn',
		danger: 'bg-danger-surface text-danger',
		info: 'bg-accent-surface text-accent'
	};
</script>

<span
	data-tone={tone}
	{...rest}
	class="inline-flex items-center rounded-full px-2.5 py-0.5 text-sm font-medium whitespace-nowrap {TONE[
		tone
	]}{className ? ` ${className}` : ''}"
>
	{#if icon}
		{@const Glyph = icon}
		<Glyph size={12} class="mr-1 shrink-0" aria-hidden="true" />
	{:else if dot}
		<span class="mr-1.5 size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
	{/if}
	{@render children()}
</span>
