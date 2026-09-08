<script lang="ts">
	import { CircleCheck, TriangleAlert } from '@lucide/svelte';
	import type { Component } from 'svelte';

	/**
	 * A10's tinted block. The workhorse of the redesign: A1's needs-attention
	 * rows, A4's blocked sub-row, A6's untranslated banner, A8's secret reveal.
	 *
	 * A block, never a modal — A8 gives the reason and it generalises: a modal
	 * would be the only path to what it holds, and closing it by accident would
	 * lose it.
	 */
	let {
		tone,
		title,
		action = null,
		children
	}: {
		tone: 'info' | 'warn' | 'danger';
		title: string;
		action?: { href: string; label: string } | null;
		children: import('svelte').Snippet;
	} = $props();

	const SURFACE = {
		info: 'border-accent/30 bg-accent-surface',
		warn: 'border-warn/30 bg-warn-surface',
		danger: 'border-danger/30 bg-danger-surface'
	};

	const INK = { info: 'text-accent', warn: 'text-warn', danger: 'text-danger' };

	const GLYPH: Record<'info' | 'warn' | 'danger', Component> = {
		info: CircleCheck,
		warn: TriangleAlert,
		danger: TriangleAlert
	};

	// `{@const}` is only legal as a block's or component's immediate child, and
	// this div is neither — resolved with `$derived` instead.
	let Glyph = $derived(GLYPH[tone]);
</script>

<div class="flex items-start gap-3 rounded-md border px-4 py-3 {SURFACE[tone]}">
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
