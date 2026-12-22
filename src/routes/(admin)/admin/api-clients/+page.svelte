<script lang="ts">
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { apiScopeLabel } from '#lib/admin/words.ts';
	import { isScope } from '#lib/scopes.ts';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	// From the load through `$types`, never from `#lib/server/**`.
	type Row = PageData['principals'][number];
</script>

<PageHeader title={m.nav_api_clients()} description={m.admin_api_clients_intro()}>
	{#snippet actions()}
		<Button
			href={localizePath('/admin/api-clients/new', data.locale)}
			variant="primary"
			data-testid="api-client-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

{#if !data.apiEnabled}
	<div class="mb-6 max-w-prose">
		<Notice
			tone="warn"
			title={m.admin_api_clients_api_off_title()}
			data-testid="api-clients-api-off"
		>
			{m.admin_api_clients_api_off()}
		</Notice>
	</div>
{/if}

{#snippet nameCell(row: Row)}
	<a
		href={localizePath(`/admin/api-clients/${row.id}`, data.locale)}
		data-testid="api-client-name-{row.id}"
		class="underline underline-offset-4"
	>
		{row.name}
	</a>
{/snippet}

{#snippet clientIdCell(row: Row)}<span class="font-mono text-sm wrap-anywhere">
		{row.clientId}
	</span>{/snippet}

{#snippet scopesCell(row: Row)}
	<span class="text-sm">
		{row.scopes.map((scope) => (isScope(scope) ? apiScopeLabel(scope) : scope)).join(', ') || '—'}
	</span>
{/snippet}

{#snippet credentialsCell(row: Row)}{row.liveCredentials}{/snippet}

{#snippet lastCallCell(row: Row)}
	{row.lastCallAt ? formatDay(row.lastCallAt, data.locale) : m.admin_api_client_no_call()}
{/snippet}

{#snippet stateCell(row: Row)}
	<Badge tone={row.disabled ? 'neutral' : 'ok'} data-testid="api-client-state-{row.id}">
		{row.disabled ? m.admin_api_client_disabled() : m.admin_api_client_active()}
	</Badge>
{/snippet}

{#if data.principals.length === 0}
	<EmptyState
		data-testid="api-clients-empty"
		title={m.admin_api_clients_empty_title()}
		message={m.admin_api_clients_empty_message()}
	>
		<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
		<Button
			variant="secondary"
			href={localizePath('/admin/api-clients/new', data.locale)}
			data-testid="api-clients-empty-create"
		>
			{m.admin_api_clients_empty_action()}
		</Button>
	</EmptyState>
{:else}
	<DataTable
		rows={data.principals}
		testIdPrefix="api-client"
		searchText={(row) => [row.name, row.clientId, row.scopes.join(' ')].join(' ')}
		columns={[
			{
				key: 'name',
				header: m.admin_api_client_name(),
				cell: nameCell,
				sortValue: (row) => row.name
			},
			{
				key: 'clientId',
				header: m.admin_api_client_client_id(),
				hideBelow: 'lg',
				cell: clientIdCell
			},
			{
				key: 'scopes',
				header: m.admin_api_client_scopes(),
				hideBelow: 'md',
				cell: scopesCell
			},
			{
				key: 'credentials',
				header: m.admin_api_client_live_credentials(),
				hideBelow: 'md',
				cell: credentialsCell,
				sortValue: (row) => row.liveCredentials
			},
			{
				key: 'lastCall',
				header: m.admin_api_client_last_call(),
				hideBelow: 'md',
				cell: lastCallCell,
				sortValue: (row) => row.lastCallAt?.getTime() ?? 0
			},
			{ key: 'state', header: m.admin_status(), cell: stateCell, sortValue: (row) => +row.disabled }
		]}
	/>
{/if}
