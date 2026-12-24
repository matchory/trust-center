<script lang="ts">
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import Layers from '@lucide/svelte/icons/layers';
	import type { ScopeTier } from '#lib/access-types.ts';

	let {
		tiers,
		documentCount,
		groupIds = [],
		groupNames = {},
		change = null
	}: {
		tiers: ScopeTier[];
		documentCount: number;
		groupIds?: string[];
		groupNames?: Record<string, string>;
		change?: { href: string } | null;
	} = $props();

	let parts = $derived([
		...tiers.map((tier) => scopeTierLabel(tier)),
		...groupIds.map((id) => groupNames[id] ?? id),
		...(documentCount > 0 ? [m.admin_scope_document_count({ count: documentCount })] : [])
	]);
</script>

<span data-testid="scope-summary" class="inline-flex items-center text-sm text-ink-muted">
	<Layers size={14} class="mr-1 shrink-0" aria-hidden="true" />
	{parts.length > 0 ? parts.join(', ') : m.admin_scope_empty()}
	{#if change}
		<a href={change.href} class="ml-2 text-accent underline underline-offset-4">
			{m.admin_change()}
		</a>
	{/if}
</span>
