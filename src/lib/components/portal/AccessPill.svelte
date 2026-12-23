<script lang="ts">
	import Lock from '@lucide/svelte/icons/lock';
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
	{#if tier === 'nda'}<Lock size={13} class="shrink-0" aria-hidden="true" />{/if}
	{tierLabel(tier, where)}
</span>
