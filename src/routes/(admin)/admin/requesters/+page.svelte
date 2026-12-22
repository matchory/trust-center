<script lang="ts">
	import Badge from '#lib/components/ui/Badge.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'email', header: m.admin_requester() },
		{ key: 'company', header: m.admin_company(), hideBelow: 'md' as const },
		{ key: 'firstSeenAt', header: m.admin_first_seen_at(), hideBelow: 'md' as const },
		{ key: 'grants', header: m.nav_grants(), hideBelow: 'md' as const },
		{ key: 'state', header: m.admin_status() }
	]);
</script>

<PageHeader title={m.nav_requesters()} description={m.admin_requesters_intro()} />

<DataTable
	rows={data.requesters}
	{columns}
	testIdPrefix="requester"
	searchText={(row) => [row.email, row.name, row.company].join(' ')}
>
	{#snippet cell(row, key)}
		{#if key === 'email'}
			<a
				href={localizePath(`/admin/requesters/${row.id}`, data.locale)}
				class="font-medium wrap-anywhere underline underline-offset-4"
			>
				{row.email}
			</a>
			<span class="block text-sm text-ink-muted">{row.name}</span>
		{:else if key === 'company'}<span class="wrap-anywhere">{row.company}</span>
		{:else if key === 'firstSeenAt'}{formatDay(row.firstSeenAt, data.locale)}
		{:else if key === 'grants'}{row.grantCount}
		{:else if key === 'state'}
			<Badge tone={row.purgedAt ? 'neutral' : 'ok'} data-testid="requester-state-{row.id}">
				{row.purgedAt ? m.admin_requester_purged() : m.admin_requester_active()}
			</Badge>
		{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="requesters-empty"
			title={m.admin_requesters_empty_title()}
			message={m.admin_requesters_empty_message()}
		/>
	{/snippet}
</DataTable>
