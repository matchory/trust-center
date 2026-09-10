<script lang="ts">
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import RequestStateBadge from '$lib/components/admin/RequestStateBadge.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { REQUEST_SEGMENT_LABEL, REQUEST_SEGMENTS } from '$lib/admin-types';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { page } from '$app/state';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	// The row type comes from the load through `$types`, never from
	// `$lib/server/**`: a component may not import a server module.
	type Row = PageData['requests'][number];

	// Pending first, because that is the only status carrying work; within a
	// status the newest is the one most likely being asked about. It still matters
	// under `all`, which is the segment that mixes them.
	const ORDER = ['pending', 'info_requested', 'approved', 'denied'];
	let rows = $derived(
		[...data.requests].sort(
			(a, b) =>
				ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
				b.createdAt.getTime() - a.createdAt.getTime()
		)
	);

	/**
	 * §9.1: *a pending request turns amber once it has waited more than one
	 * working day.* Computed here rather than in the load because the threshold is
	 * a day — the milliseconds between the server's render and the browser's
	 * cannot move the answer, so there is nothing for a serialised value to buy.
	 */
	function waitingHours(row: Row): number {
		return (Date.now() - row.createdAt.getTime()) / 3_600_000;
	}
</script>

{#snippet requesterCell(row: Row)}
	<a
		href={localizePath(`/admin/requests/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{row.email}
	</a>
	<span class="ml-2 text-sm text-ink-muted">{row.name}</span>
{/snippet}

{#snippet companyCell(row: Row)}{row.company}{/snippet}

{#snippet scopeCell(row: Row)}
	<!-- A request carries no groups: §4.2 keeps them off the public form. -->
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
		<!-- The rule as the *decision* named it (spec §9.1). `text-xs` is the
		     micro-label step under the retuned ladder, which is what a sub-line
		     under a badge is. -->
		<span data-testid="request-rule-{row.id}" class="mt-1 block text-xs text-ink-muted">
			{rule.pattern
				? m.admin_request_decided_by_rule({ pattern: rule.pattern })
				: m.admin_request_rule_gone()}
		</span>
	{/if}
{/snippet}

{#snippet requestedAtCell(row: Row)}{formatDate(row.createdAt, data.locale)}{/snippet}

<PageHeader title={m.nav_requests()} description={m.admin_requests_intro()}>
	{#snippet actions()}
		<!-- The current query string, not just the segment: what downloads must
		     match what is on screen (the audit export's own rule). `secondary`,
		     because the work on this screen is deciding a request and A10 allows
		     one filled button per page — §11 asserts it. -->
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
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => row.email
		},
		{
			key: 'company',
			header: m.admin_company(),
			cell: companyCell,
			sortValue: (row) => row.company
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
