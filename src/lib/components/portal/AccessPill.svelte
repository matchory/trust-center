<script lang="ts">
	import { Lock } from '@lucide/svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import type { DocumentTier } from '#lib/content-types.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import { PILL_CLASS, PILL_TONE, type PillTone } from './styles';

	let {
		tier,
		where = 'list',
		class: className = '',
		...rest
	}: {
		tier: DocumentTier;
		/** The short list label, or the request form's longer one (spec §5.5). */
		where?: 'list' | 'request';
	} & HTMLAttributes<HTMLSpanElement> = $props();

	const TONE: Record<DocumentTier, PillTone> = {
		public: 'accent',
		request: 'warn',
		nda: 'neutral'
	};
</script>

<span
	data-tier={tier}
	{...rest}
	class="{PILL_CLASS} {PILL_TONE[TONE[tier]]}{className ? ` ${className}` : ''}"
>
	<!-- The lock tells the NDA tier from "On request" without its colour; the
	     word beside it is what a screen reader needs, so the glyph is hidden. -->
	{#if tier === 'nda'}<Lock size={13} class="shrink-0" aria-hidden="true" />{/if}
	{tierLabel(tier, where)}
</span>
