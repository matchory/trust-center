<script lang="ts">
	import { Info, OctagonAlert, TriangleAlert } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * A10's tinted block. The workhorse of the redesign: A1's needs-attention
	 * rows, A4's blocked sub-row, A6's untranslated banner, A8's secret reveal.
	 *
	 * A block, never a modal — A8 gives the reason and it generalises: a modal
	 * would be the only path to what it holds, and closing it by accident would
	 * lose it.
	 */
	// `class` is pulled out of the rest props on purpose — see `Input.svelte`:
	// a literal `class=` written after `{...rest}` wins over a caller's, so
	// spreading and then setting the attribute would silently discard it.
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

	/**
	 * Three shapes, not three tints. A10's rationale for glyphs on badges is
	 * that amber and red converge under deuteranopia and that these screens get
	 * printed into audit packs in monochrome — which applies to a tinted block
	 * exactly as it does to a badge, and only if the shapes differ. Circle,
	 * triangle and octagon are distinguishable with no colour at all.
	 *
	 * `CircleCheck` is deliberately *not* here: it already means "complete /
	 * published / on file" in `ContentStateBadge`, `RequestStateBadge` and
	 * `LocaleTabs`, and one glyph carrying two meanings in one console is worse
	 * than no glyph.
	 */
	const GLYPH: Record<'info' | 'warn' | 'danger', Component> = {
		info: Info,
		warn: TriangleAlert,
		danger: OctagonAlert
	};

	// `{@const}` is only legal as a block's or component's immediate child, and
	// this div is neither — resolved with `$derived` instead.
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
