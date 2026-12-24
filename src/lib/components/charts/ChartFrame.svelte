<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import ChartSkeleton, { type ChartKind } from './ChartSkeleton.svelte';

	let {
		label,
		kind,
		count = undefined,
		height,
		width = $bindable(0),
		class: className = '',
		'data-testid': testId,
		children
	}: {
		label: string;
		kind: ChartKind;
		count?: number;
		height: number;
		width?: number;
		class?: string;
		'data-testid'?: string;
		children: Snippet;
	} = $props();

	let mounted = $state(false);
	onMount(() => {
		mounted = true;
	});
</script>

<div
	class="relative {className}"
	role="img"
	aria-label={label}
	data-testid={testId}
	bind:clientWidth={width}
>
	<!-- Holds the height before the chart is drawn; a style attribute would be refused by the CSP. -->
	<svg {height} class="block w-px" aria-hidden="true"></svg>
	<div class="absolute inset-0">
		{#if mounted}
			{@render children()}
		{:else}
			<ChartSkeleton {kind} {count} />
		{/if}
	</div>
</div>
