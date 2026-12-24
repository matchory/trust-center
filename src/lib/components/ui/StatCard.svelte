<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		label,
		value,
		tone = 'neutral',
		detail = null,
		href = null,
		icon = null,
		class: className = '',
		children = null,
		...rest
	}: {
		label: string;
		value: string | number;
		tone?: 'neutral' | 'accent' | 'warn' | 'danger';
		detail?: string | null;
		href?: string | null;
		icon?: Component | null;
		children?: Snippet | null;
	} & Omit<HTMLAttributes<HTMLElement>, 'children'> = $props();

	const SURFACE = {
		neutral: 'border-line bg-panel text-ink',
		accent: 'border-accent bg-accent text-accent-ink',
		warn: 'border-warn/30 bg-warn-surface text-warn',
		danger: 'border-danger/30 bg-danger-surface text-danger'
	};

	const DETAIL = {
		neutral: 'text-ink-muted',
		accent: 'text-accent-ink',
		warn: 'text-warn',
		danger: 'text-danger'
	};
</script>

<svelte:element
	this={href ? 'a' : 'div'}
	{...rest}
	{href}
	data-tone={tone}
	class="flex flex-col gap-2 overflow-hidden rounded-xl border p-5 {SURFACE[tone]}{className
		? ` ${className}`
		: ''}"
>
	<div class="flex items-start gap-2">
		<span class="text-lg">{label}</span>
		{#if icon}
			{@const Glyph = icon}
			<Glyph size={14} class="ml-auto shrink-0 opacity-70" aria-hidden="true" />
		{/if}
	</div>

	<span class="text-2xl tabular">{value}</span>
	{#if detail}<span class="text-base {DETAIL[tone]}">{detail}</span>{/if}
	{#if children}{@render children()}{/if}
</svelte:element>
