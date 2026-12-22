<script lang="ts">
	import { initials } from '#lib/initials.ts';

	/** The tile stays light in dark mode, where a dark logo would vanish. */
	let {
		url,
		name,
		size = 'md',
		class: className = ''
	}: {
		url: string | null;
		name: string;
		size?: 'sm' | 'md';
		class?: string;
	} = $props();

	const box = $derived(size === 'sm' ? 'size-7 text-[0.6875rem]' : 'size-9 text-xs');
</script>

{#if url}
	<span
		class="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-[var(--ui-light-panel)] p-1 {box} {className}"
		data-testid="vendor-logo"
	>
		<img src={url} alt="" class="max-h-full max-w-full object-contain" loading="lazy" />
	</span>
{:else}
	<span
		class="inline-flex shrink-0 items-center justify-center rounded-md border border-line bg-panel-muted font-medium text-ink-muted {box} {className}"
		aria-hidden="true"
		data-testid="vendor-monogram"
	>
		{initials(name)}
	</span>
{/if}
