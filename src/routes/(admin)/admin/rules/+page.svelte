<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const ACTION_LABEL: Record<string, () => string> = {
		auto_approve: () => m.admin_rule_action_auto_approve(),
		review: () => m.admin_rule_action_review(),
		deny: () => m.admin_rule_action_deny()
	};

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
		{:else if key === 'action'}{ACTION_LABEL[row.action]?.() ?? row.action}
		{:else if key === 'tiers'}
			<!-- Only `auto_approve` reads the tier set; showing it elsewhere would
			     suggest it decides something. -->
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
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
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
