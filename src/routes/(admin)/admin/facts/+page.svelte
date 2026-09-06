<script lang="ts">
	import { enhance } from '$app/forms';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import { formatDate } from '$lib/format';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'pattern', header: m.admin_rule_pattern() },
		{ key: 'label', header: m.admin_label_key() },
		{ key: 'assertedBy', header: m.admin_fact_asserted_by() },
		{ key: 'assertedAt', header: m.admin_fact_asserted_at() },
		{ key: 'delete', header: '' }
	]);

	// `id` is the `domain_label` row's own uuid, not a display key: a fact has
	// no natural short identifier the way a label's key or a rule's pattern
	// alone would be (the same pattern can carry several labels), so DataTable
	// rows and test-ids on the uuid directly.
	let rows = $derived(
		data.facts.map((fact) => ({
			id: fact.id,
			pattern: fact.pattern,
			label: fact.labelKey,
			tokenName: fact.tokenName,
			assertedAt: fact.assertedAt,
			satisfiesNoRule: fact.satisfiesNoRule
		}))
	);
</script>

<h1 class="mb-2 text-2xl font-semibold">{m.nav_facts()}</h1>
<p class="mb-6 max-w-2xl text-sm text-neutral-600">{m.admin_facts_intro()}</p>

{#if data.facts.length === 0}
	<p data-testid="facts-empty" class="rounded border bg-white p-4 text-sm text-neutral-600">
		{m.admin_facts_empty()}
	</p>
{:else}
	<DataTable
		{rows}
		{columns}
		testIdPrefix="fact-row"
		searchText={(row) => [row.pattern, row.label, row.tokenName].join(' ')}
	>
		{#snippet cell(row, key)}
			{#if key === 'pattern'}
				<span class="font-mono text-xs">{row.pattern}</span>
				{#if row.satisfiesNoRule}
					<p data-testid="fact-warning-{row.id}" class="mt-1 text-xs text-red-700">
						{m.admin_fact_no_rule()}
					</p>
				{/if}
			{:else if key === 'label'}
				<span class="font-mono text-xs">{row.label}</span>
			{:else if key === 'assertedBy'}
				{row.tokenName}
			{:else if key === 'assertedAt'}
				{formatDate(row.assertedAt, data.locale)}
			{:else if key === 'delete'}
				<form method="POST" action="?/delete" use:enhance>
					<input type="hidden" name="id" value={row.id} />
					<button data-testid="fact-delete-{row.id}" class="rounded border px-2 py-1 text-xs">
						{m.admin_delete()}
					</button>
				</form>
			{/if}
		{/snippet}
	</DataTable>
{/if}
