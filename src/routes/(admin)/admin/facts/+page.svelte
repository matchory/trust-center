<script lang="ts">
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'pattern', header: m.admin_rule_pattern() },
		{ key: 'label', header: m.admin_fact_label() },
		{ key: 'assertedBy', header: m.admin_fact_asserted_by(), hideBelow: 'md' as const },
		{ key: 'assertedAt', header: m.admin_fact_asserted_at(), hideBelow: 'md' as const },
		{ key: 'delete', header: '' }
	]);

	let rows = $derived(
		data.facts.map((fact) => ({
			id: fact.id,
			pattern: fact.pattern,
			label: fact.labelName,
			labelKey: fact.labelKey,
			clientName: fact.clientName,
			assertedAt: fact.assertedAt,
			satisfiesNoRule: fact.satisfiesNoRule
		}))
	);
</script>

<PageHeader title={m.nav_facts()} description={m.admin_facts_intro()} />

{#if data.facts.length === 0}
	<EmptyState
		data-testid="facts-empty"
		title={m.admin_facts_empty_title()}
		message={m.admin_facts_empty_message()}
	>
		<Button
			variant="primary"
			href={localizePath('/admin/api-clients/new', data.locale)}
			data-testid="facts-empty-create"
		>
			{m.admin_facts_empty_action()}
		</Button>
	</EmptyState>
{:else}
	<DataTable
		{rows}
		{columns}
		testIdPrefix="fact-row"
		searchText={(row) => [row.pattern, row.label, row.labelKey, row.clientName].join(' ')}
	>
		{#snippet cell(row, key)}
			{#if key === 'pattern'}
				<span class="block min-w-44 font-mono text-sm wrap-anywhere">{row.pattern}</span>
				{#if row.satisfiesNoRule}
					<span
						class="mt-1 block max-w-prose text-sm text-warn"
						data-testid="fact-warning-{row.id}"
					>
						{m.admin_fact_no_rule()}
					</span>
				{/if}
			{:else if key === 'label'}
				<span class="grid">
					<span>{row.label}</span>
					<span class="font-mono text-sm text-ink-muted">{row.labelKey}</span>
				</span>
			{:else if key === 'assertedBy'}
				{row.clientName}
			{:else if key === 'assertedAt'}
				{formatDay(row.assertedAt, data.locale)}
			{:else if key === 'delete'}
				<ConfirmAction
					action="?/delete"
					size="sm"
					testId="fact-delete-{row.id}"
					label={m.admin_delete()}
					sentence={m.admin_fact_delete_confirm({ pattern: row.pattern, label: row.label })}
				>
					{#snippet fields()}
						<input type="hidden" name="id" value={row.id} />
					{/snippet}
				</ConfirmAction>
			{/if}
		{/snippet}
	</DataTable>
{/if}
