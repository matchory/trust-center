<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import ChartSkeleton, { type ChartKind } from './ChartSkeleton.svelte';
	import { library, type ChartParts } from './library.svelte.ts';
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
		/** Drawn once the chart library is here, from its parts. */
		children: Snippet<[ChartParts]>;
	} = $props();

	onMount(() => library.load());
</script>

<div class="relative {className}" data-testid={testId} bind:clientWidth={width}>
	<!-- An image hides what it holds from a screen reader, the message included. -->
	<div role={library.failed ? undefined : 'img'} aria-label={library.failed ? undefined : label}>
		<!-- Holds the height before the chart is drawn; a style attribute would be refused by the CSP. -->
		<svg {height} class="block w-px" aria-hidden="true"></svg>
		<div class="absolute inset-0">
			{#if library.parts}
				{@render children(library.parts)}
			{:else if library.failed}
				<p
					class="flex h-full flex-wrap content-center items-center justify-center gap-x-2 px-5 text-center text-sm text-ink-muted"
					data-testid="chart-failed"
				>
					{m.admin_chart_failed()}
					<button
						type="button"
						class="cursor-pointer rounded-xs underline underline-offset-4 hover:text-ink"
						onclick={() => location.reload()}
					>
						{m.admin_chart_reload()}
					</button>
				</p>
			{:else}
				<ChartSkeleton {kind} {count} />
			{/if}
		</div>
	</div>
	{#if library.parts && marks.length > 0}
		<MarkKeys {marks} {label} {columns} {onmark} {onpick} />
	{/if}
</div>
