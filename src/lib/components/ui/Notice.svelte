<script lang="ts">
	import Info from '@lucide/svelte/icons/info';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		tone,
		title,
		action = null,
		class: className = '',
		children,
		...rest
	}: {
		tone: 'info' | 'warn' | 'danger';
		title: string;
		action?: { href: string; label: string } | null;
		children: import('svelte').Snippet;
	} & HTMLAttributes<HTMLDivElement> = $props();

	const SURFACE = {
		info: 'border-accent/30 bg-accent-surface',
		warn: 'border-warn/30 bg-warn-surface',
		danger: 'border-danger/30 bg-danger-surface'
	};

	const INK = { info: 'text-accent', warn: 'text-warn', danger: 'text-danger' };

	const GLYPH: Record<'info' | 'warn' | 'danger', Component> = {
		info: Info,
		warn: TriangleAlert,
		danger: OctagonAlert
	};

	let Glyph = $derived(GLYPH[tone]);
</script>

<div
	{...rest}
	class="flex items-start gap-3 rounded-xl border px-5 py-4 {SURFACE[tone]}{className
		? ` ${className}`
		: ''}"
>
	<Glyph size={16} class="mt-0.5 shrink-0 {INK[tone]}" aria-hidden="true" />

	<div class="grid gap-1">
		<p class="text-lg {INK[tone]}">{title}</p>
		<div class="text-base text-ink-muted">{@render children()}</div>
	</div>

	{#if action}
		<a
			href={action.href}
			class="ml-auto shrink-0 text-base whitespace-nowrap {INK[tone]} underline underline-offset-4"
		>
			{action.label} →
		</a>
	{/if}
</div>
