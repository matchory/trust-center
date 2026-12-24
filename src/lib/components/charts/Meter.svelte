<script lang="ts">
	let {
		share,
		rest = 'none'
	}: {
		share: number;
		/** What fills the remainder: nothing, a faint track for a share of a limit, or the second part of a split. */
		rest?: 'none' | 'track' | 'part';
	} = $props();

	const REST = { track: 'fill-accent/15', part: 'fill-accent/40' };
	let filled = $derived(Math.max(0, Math.min(1, share)) * 100);
</script>

<svg class="h-2 w-full" aria-hidden="true">
	{#if rest !== 'none'}<rect width="100%" height="100%" rx="4" class={REST[rest]} />{/if}
	{#if filled > 0}<rect width="{filled}%" height="100%" rx="4" class="fill-accent" />{/if}
	{#if rest === 'part' && filled > 0 && filled < 100}
		<rect x="{filled}%" width="2" height="100%" class="fill-panel" />
	{/if}
</svg>
