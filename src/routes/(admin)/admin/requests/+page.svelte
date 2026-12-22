<script lang="ts">
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { REQUEST_SEGMENT_LABEL, REQUEST_SEGMENTS } from '#lib/admin-types.ts';
	import { requestRowAction } from '#lib/admin/request-row.ts';
	import { formatDateTime } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { page } from '$app/state';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = PageData['requests'][number];

	const ORDER = ['pending', 'info_requested', 'approved', 'denied'];
	let rows = $derived(
		[...data.requests].sort(
			(a, b) =>
				ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
				b.createdAt.getTime() - a.createdAt.getTime()
		)
	);

	function waitingHours(row: Row): number {
		return (Date.now() - row.createdAt.getTime()) / 3_600_000;
	}
</script>

{#snippet requesterCell(row: Row)}
	<IdentityCell
		primary={row.email}
		secondary="{row.name} · {row.company}"
		name={row.name}
		href={localizePath(`/admin/requests/${row.id}`, data.locale)}
	/>
{/snippet}

{#snippet domainCell(row: Row)}<span class="mono">{row.companyDomain}</span>{/snippet}

{#snippet scopeCell(row: Row)}
	<ScopeSummary tiers={row.tiers} documentCount={row.documentCount} />
{/snippet}

{#snippet statusCell(row: Row)}
	{@const rule = data.rules[row.id]}
	<RequestStateBadge
		status={row.status}
		decidedByStaffId={row.decidedByStaffId}
		waitingHours={waitingHours(row)}
		data-testid="request-status-{row.id}"
	/>
	{#if rule}
		<span data-testid="request-rule-{row.id}" class="mt-1 block text-xs text-ink-muted">
			{rule.pattern
				? m.admin_request_decided_by_rule({ pattern: rule.pattern })
				: m.admin_request_rule_gone()}
		</span>
	{/if}
{/snippet}

{#snippet requestedAtCell(row: Row)}{formatDateTime(row.createdAt, data.locale)}{/snippet}

<PageHeader title={m.nav_requests()} description={m.admin_requests_intro()}>
	{#snippet actions()}
		<Button
			href={`${localizePath('/admin/requests/export', data.locale)}${page.url.search}`}
			size="sm"
			variant="secondary"
			data-testid="request-export"
		>
			{m.admin_requests_export()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	{rows}
	testIdPrefix="request"
	searchText={(row) => [row.email, row.name, row.company, row.status].join(' ')}
	segments={REQUEST_SEGMENTS.map((value) => ({
		value,
		label: REQUEST_SEGMENT_LABEL[value](),
		count: data.counts[value],
		href: `${localizePath('/admin/requests', data.locale)}?segment=${value}`
	}))}
	activeSegment={data.segment}
	actions={(row) => [requestRowAction(row, data.locale, 'request')]}
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => row.email
		},
		{
			key: 'domain',
			header: m.admin_domain(),
			cell: domainCell,
			sortValue: (row) => row.companyDomain
		},
		{ key: 'scope', header: m.admin_scope(), cell: scopeCell },
		{ key: 'status', header: m.admin_status(), cell: statusCell },
		{
			key: 'requestedAt',
			header: m.admin_requested_at(),
			cell: requestedAtCell,
			sortValue: (row) => row.createdAt.getTime()
		}
	]}
/>
