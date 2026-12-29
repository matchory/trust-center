<script lang="ts">
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { REQUEST_SEGMENT_LABEL, REQUEST_SEGMENTS } from '#lib/admin-types.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import { requestRowAction } from '#lib/admin/request-row.ts';
	import { formatDateTime, formatDay } from '#lib/format.ts';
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

	const segmentHref = (segment: string) => {
		const params = new URLSearchParams(page.url.search);
		params.set('segment', segment);
		return `${localizePath('/admin/requests', data.locale)}?${params}`;
	};

	const BINS = [
		m.admin_insights_bin_hour,
		m.admin_insights_bin_hours,
		m.admin_insights_bin_day,
		m.admin_insights_bin_days,
		m.admin_insights_bin_week,
		m.admin_insights_bin_longer
	];
	const hour = (value: number) => `${String(value % 24).padStart(2, '0')}:00`;

	/** What the address narrows the list to, a phrase each. */
	let narrowing = $derived.by(() => {
		const narrowed = data.narrowed;
		if (!narrowed) return [];
		const { query, drill, period } = narrowed;
		const timezone = query.timezone;
		const day = (value: string) => formatDay(new Date(value), data.locale);
		const moment = (value: string) =>
			new Intl.DateTimeFormat(data.locale, {
				dateStyle: 'medium',
				timeStyle: 'short',
				timeZone: timezone
			}).format(new Date(value));
		// 2024-01-01 was a Monday.
		const weekday = (value: number) =>
			new Intl.DateTimeFormat(data.locale, { weekday: 'long', timeZone: 'UTC' }).format(
				Date.UTC(2024, 0, value)
			);
		const bucket = {
			day: m.admin_requests_narrowed_bucket_day,
			week: m.admin_requests_narrowed_bucket_week,
			month: m.admin_requests_narrowed_bucket_month
		};
		const stage = {
			verified: m.admin_requests_narrowed_stage_verified,
			approved: m.admin_requests_narrowed_stage_approved,
			downloaded: m.admin_requests_narrowed_stage_downloaded
		};
		return [
			period &&
				m.admin_requests_narrowed_span({
					from: moment(period.from),
					to: moment(period.to),
					timezone
				}),
			period && drill.bucket && bucket[period.unit]({ day: day(drill.bucket) }),
			drill.weekday !== undefined &&
				m.admin_requests_narrowed_weekday({ weekday: weekday(drill.weekday), timezone }),
			drill.hour !== undefined &&
				m.admin_requests_narrowed_hour({
					hour: hour(drill.hour),
					next: hour(drill.hour + 1),
					timezone
				}),
			drill.stage && stage[drill.stage](),
			drill.wait !== undefined && m.admin_requests_narrowed_wait({ bin: BINS[drill.wait]!() }),
			query.company && m.admin_requests_narrowed_company({ domain: query.company }),
			query.documentId &&
				m.admin_requests_narrowed_document({
					document: narrowed.document ?? m.admin_dashboard_deleted_document()
				}),
			query.tier &&
				query.tier !== 'public' &&
				m.admin_requests_narrowed_tier({ tier: scopeTierLabel(query.tier) }),
			query.tier === 'public' &&
				m.admin_requests_narrowed_tier({ tier: m.admin_dashboard_downloads_public() }),
			query.label && m.admin_requests_narrowed_label({ label: query.label })
		].filter((phrase) => typeof phrase === 'string' && phrase !== '');
	});
</script>

{#snippet requesterCell(row: Row)}
	<IdentityCell
		primary={row.requesterPurged ? m.admin_request_erased_title() : row.name}
		secondary={row.requesterPurged ? null : row.email}
		name={row.name}
		email={row.requesterPurged ? null : row.email}
		href={localizePath(`/admin/requests/${row.id}`, data.locale)}
	/>
{/snippet}

{#snippet companyCell(row: Row)}{row.company}{/snippet}

{#snippet scopeCell(row: Row)}
	<ScopeSummary tiers={row.tiers} documentCount={row.documentCount} />
{/snippet}

{#snippet statusCell(row: Row)}
	{@const rule = data.rules[row.id]}
	<RequestStateBadge
		status={row.status}
		decidedByStaffId={row.decidedByStaffId}
		closedByErasure={row.closedByErasure}
		waitingSince={row.createdAt}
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
		{#if data.mayExport && rows.length > 0}
			<Button
				href={`${localizePath('/admin/requests/export', data.locale)}${page.url.search}`}
				size="sm"
				variant="secondary"
				data-testid="request-export"
			>
				{m.admin_requests_export()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if data.narrowed}
	<div class="mb-4" data-testid="requests-narrowed">
		<Panel title={m.admin_requests_narrowed()}>
			<ul class="grid list-disc gap-1 pl-5 text-sm">
				{#each narrowing as phrase (phrase)}<li>{phrase}</li>{/each}
			</ul>
			{#if data.narrowed.unverified > 0}
				<p class="mt-3 text-sm text-ink-muted" data-testid="requests-narrowed-unverified">
					{m.admin_requests_narrowed_unverified({ count: data.narrowed.unverified })}
				</p>
			{/if}
			<p class="mt-3 text-sm">
				<a
					href={localizePath('/admin/requests', data.locale)}
					class="underline underline-offset-4"
					data-testid="requests-narrowed-clear"
				>
					{m.admin_requests_narrowed_clear()}
				</a>
			</p>
		</Panel>
	</div>
{/if}

{#snippet emptyState()}
	<EmptyState
		data-testid="requests-empty"
		title={m.admin_requests_empty_title()}
		message={m.admin_requests_empty_message()}
	/>
{/snippet}

<DataTable
	{rows}
	testIdPrefix="request"
	empty={data.counts.all === 0 && !data.narrowed ? emptyState : null}
	searchText={(row) => [row.email, row.name, row.company, row.companyDomain, row.status].join(' ')}
	segments={REQUEST_SEGMENTS.map((value) => ({
		value,
		label: REQUEST_SEGMENT_LABEL[value](),
		count: data.counts[value],
		href: segmentHref(value)
	}))}
	activeSegment={data.segment}
	actions={(row) => [requestRowAction(row, data.locale, 'request')]}
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => row.name
		},
		{
			key: 'company',
			header: m.admin_company(),
			hideBelow: 'lg',
			cell: companyCell,
			sortValue: (row) => row.company
		},
		{ key: 'scope', header: m.admin_scope(), hideBelow: 'md', cell: scopeCell },
		{ key: 'status', header: m.admin_status(), cell: statusCell },
		{
			key: 'requestedAt',
			header: m.admin_requested_at(),
			hideBelow: 'md',
			cell: requestedAtCell,
			sortValue: (row) => row.createdAt.getTime()
		}
	]}
/>
