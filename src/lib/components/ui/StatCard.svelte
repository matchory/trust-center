<script lang="ts">
	import type { Component } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * A1's KPI tile. `tone` is the tile's *severity*, not its subject: A1 fills
	 * only the tile carrying work ("waiting for a decision") and tints the two
	 * that report a problem, so a glance at the row says whether anything needs
	 * a person.
	 */
	// `class` is pulled out of the rest props on purpose — see `Input.svelte`:
	// a literal `class=` written after `{...rest}` wins over a caller's, so
	// spreading and then setting the attribute would silently discard it.
	let {
		label,
		value,
		tone = 'neutral',
		detail = null,
		href = null,
		icon = null,
		class: className = '',
		...rest
	}: {
		label: string;
		value: string | number;
		tone?: 'neutral' | 'accent' | 'warn' | 'danger';
		detail?: string | null;
		href?: string | null;
		icon?: Component | null;
	} & HTMLAttributes<HTMLElement> = $props();

	const SURFACE = {
		neutral: 'border-line bg-panel text-ink',
		accent: 'border-accent bg-accent text-accent-ink',
		warn: 'border-warn/30 bg-warn-surface text-warn',
		danger: 'border-danger/30 bg-danger-surface text-danger'
	};

	// The three tinted tones already draw their detail line in the tone's own ink
	// on the tone's own surface — the pair `theme-tokens.test.ts` pins at 4.5:1.
	// `accent` gets `text-accent-ink` at full opacity for the same reason: `/80`
	// measures 4.00:1 against the light `--ui-accent` (#1f7a5a), under the
	// threshold every other accent pair is held to. The detail already reads as
	// subordinate by size (`text-base` under a `text-2xl` value), so the opacity
	// was buying nothing the scale did not already say.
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
	class="grid content-start gap-2 rounded-xl border p-5 {SURFACE[tone]}{className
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
</svelte:element>
