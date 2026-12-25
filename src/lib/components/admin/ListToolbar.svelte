<script lang="ts">
	import { snapshot } from '$app/navigation';
	import Input from '#lib/components/ui/Input.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { ComponentProps, Snippet } from 'svelte';

	let {
		segments = null,
		active = '',
		search = true,
		query = $bindable(''),
		count,
		total,
		testIdPrefix,
		aside = null
	}: {
		segments?: ComponentProps<typeof SegmentedFilter>['segments'] | null;
		active?: string;
		search?: boolean;
		query?: string;
		count: number;
		total: number;
		testIdPrefix: string;
		aside?: Snippet | null;
	} = $props();

	// svelte-ignore state_referenced_locally
	snapshot({
		id: `${testIdPrefix}-search`,
		capture: () => query,
		restore: (searched) => (query = searched)
	});
</script>

<div class="flex flex-wrap items-center gap-3 {aside ? 'border-b border-line px-3 py-2' : 'pb-3'}">
	{#if segments}
		<SegmentedFilter {segments} {active} testIdPrefix="{testIdPrefix}-segment" />
	{/if}
	{#if search}
		<Input
			data-testid="{testIdPrefix}-search"
			value={query}
			oninput={(event) => (query = event.currentTarget.value)}
			placeholder={m.admin_search()}
			aria-label={m.admin_search()}
			class="w-64 max-w-full"
		/>
	{/if}
	<span class="text-sm text-ink-muted tabular">{m.admin_result_count({ count, total })}</span>
	{#if aside}<div class="ml-auto">{@render aside()}</div>{/if}
</div>
