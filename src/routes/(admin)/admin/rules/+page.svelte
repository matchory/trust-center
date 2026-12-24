<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { RULE_ACTION } from '#lib/admin/words.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'pattern', header: m.admin_rule_pattern() },
		{ key: 'action', header: m.admin_rule_action() },
		{ key: 'tiers', header: m.admin_rule_tiers(), hideBelow: 'md' as const },
		{ key: 'priority', header: m.admin_priority(), hideBelow: 'md' as const },
		{ key: 'note', header: m.admin_note(), hideBelow: 'md' as const }
	]);
</script>

<PageHeader title={m.nav_rules()} description={m.admin_rules_intro()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/rules/new', data.locale)}
			data-testid="rule-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.rules}
	{columns}
	testIdPrefix="rule"
	searchText={(row) => [row.pattern, row.action, row.note ?? ''].join(' ')}
>
	{#snippet cell(row, key)}
		{#if key === 'pattern'}
			<a
				href={localizePath(`/admin/rules/${row.id}`, data.locale)}
				data-testid="rule-pattern-{row.id}"
				class="block min-w-44 font-mono wrap-anywhere underline underline-offset-4"
			>
				{row.pattern}
			</a>
			{#if row.coversPublicSuffix}
				<span class="mt-1 block max-w-prose text-sm text-warn" data-testid="rule-warning-{row.id}">
					{m.admin_rule_public_suffix_warning({ suffix: row.pattern.slice(2) })}
				</span>
			{/if}
		{:else if key === 'action'}{RULE_ACTION[row.action]()}
		{:else if key === 'tiers'}
			{row.action === 'auto_approve' && row.tiers.length > 0
				? row.tiers.map((tier) => tierLabel(tier, 'list')).join(', ')
				: '—'}
		{:else if key === 'priority'}{row.priority}
		{:else if key === 'note'}{row.note ?? ''}{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="rules-empty"
			title={m.admin_rules_empty_title()}
			message={m.admin_rules_empty_message()}
		>
			<Button
				variant="secondary"
				href={localizePath('/admin/rules/new', data.locale)}
				data-testid="rules-empty-create"
			>
				{m.admin_rules_empty_action()}
			</Button>
		</EmptyState>
	{/snippet}
</DataTable>
