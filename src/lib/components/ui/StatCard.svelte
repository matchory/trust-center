<script lang="ts" module>
	export type Trend = {
		direction: 'up' | 'down' | 'flat';
		tone: 'good' | 'bad' | 'neutral';
		text: string;
	};
</script>

<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import Minus from '@lucide/svelte/icons/minus';
	import TrendingDown from '@lucide/svelte/icons/trending-down';
	import TrendingUp from '@lucide/svelte/icons/trending-up';
	import type { HTMLAttributes } from 'svelte/elements';
	import HelpTip, { type Help } from './HelpTip.svelte';

	let {
		label,
		value,
		tone = 'neutral',
		detail = null,
		trend = null,
		href = null,
		icon = null,
		help = null,
		class: className = '',
		children = null,
		...rest
	}: {
		label: string;
		value: string | number;
		tone?: 'neutral' | 'accent' | 'warn' | 'danger';
		detail?: string | null;
		trend?: Trend | null;
		href?: string | null;
		icon?: Component | null;
		/** Not with `href`: a link cannot hold a button. */
		help?: Help | null;
		children?: Snippet | null;
	} & Omit<HTMLAttributes<HTMLElement>, 'children'> = $props();

	const SURFACE = {
		neutral: 'border-line bg-panel text-ink',
		accent: 'border-accent bg-accent text-accent-ink',
		warn: 'border-warn/30 bg-warn-surface text-warn',
		danger: 'border-danger/30 bg-danger-surface text-danger'
	};

	const TREND_ICON = { up: TrendingUp, down: TrendingDown, flat: Minus };
	const TREND_TONE = { good: 'text-ok', bad: 'text-danger', neutral: '' };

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
		{#if help && !href}
			<span class="ml-auto flex"><HelpTip about={label} {...help} /></span>
		{/if}
	</div>

	<span class="text-2xl tabular">{value}</span>
	{#if detail}<span class="text-base {DETAIL[tone]}">{detail}</span>{/if}
	{#if trend}
		{@const Arrow = TREND_ICON[trend.direction]}
		<span class="flex items-center gap-2 text-base {DETAIL[tone]}" data-trend={trend.direction}>
			<Arrow
				size={18}
				class="shrink-0 {tone === 'neutral' ? TREND_TONE[trend.tone] : ''}"
				aria-hidden="true"
			/>
			{trend.text}
		</span>
	{/if}
	{#if children}{@render children()}{/if}
</svelte:element>
