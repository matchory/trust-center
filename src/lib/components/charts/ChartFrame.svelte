<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import ChartSkeleton, { type ChartKind } from './ChartSkeleton.svelte';
	import MarkKeys, { type Mark } from './MarkKeys.svelte';

	let {
		label,
		kind,
		count = undefined,
		height,
		width = $bindable(0),
		marks = [],
		columns = null,
		onmark = () => {},
		onpick = null,
		class: className = '',
		'data-testid': testId,
		children
	}: {
		label: string;
		kind: ChartKind;
		count?: number;
		height: number;
		width?: number;
		/** What the keyboard can reach: one per mark a pointer can point at. */
		marks?: readonly Mark[];
		columns?: number | null;
		onmark?: (index: number | null) => void;
		onpick?: ((index: number) => void) | null;
		class?: string;
		'data-testid'?: string;
		children: Snippet;
	} = $props();

	let mounted = $state(false);
	onMount(() => {
		mounted = true;
	});
</script>

<div class="relative {className}" data-testid={testId} bind:clientWidth={width}>
	<div role="img" aria-label={label}>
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
	{#if mounted && marks.length > 0}
		<MarkKeys {marks} {label} {columns} {onmark} {onpick} />
	{/if}
</div>
