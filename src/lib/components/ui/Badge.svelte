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
		/**
		 * The tone is emitted as `data-tone` as well as applied as classes, so a
		 * test can assert *which* reading a badge is showing without asserting a
		 * Tailwind class name — the same reason `Button` emits `data-variant`, which
		 * is what §11's one-filled-button walk reads.
		 */
		tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
		/**
		 * A10: every non-neutral badge carries a glyph, because these screens get
		 * printed into audit packs in monochrome and because amber and red
		 * converge under deuteranopia. `Active` and `Pending` pass a dot instead,
		 * deliberately — they are the highest-frequency states, and a dot reads as
		 * "a light is on" rather than as an assertion.
		 */
		icon?: Component | null;
		/**
		 * A prop, not inferred from `tone`: A10 gives a dot to exactly two states,
		 * `Active` (tone `ok`) and `Pending` (tone `neutral`), so tone cannot decide
		 * it. `icon` wins when both are given — an aged `Pending` shows the `Clock`
		 * glyph instead.
		 */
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
		<!-- aria-hidden: the label beside it already says the state, and a
		     duplicate announcement is worse than none. -->
		<Glyph size={12} class="mr-1 shrink-0" aria-hidden="true" />
	{:else if dot}
		<span class="mr-1.5 size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
	{/if}
	{@render children()}
</span>
