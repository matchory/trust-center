<script lang="ts">
	import ActivityCharts from '#lib/components/charts/ActivityCharts.svelte';
	import { nameOf } from '#lib/admin/names.ts';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import StatCard from '#lib/components/ui/StatCard.svelte';
	import { REQUEST_SEGMENT_LABEL, REQUEST_SEGMENTS } from '#lib/admin-types.ts';
	import { requestRowAction } from '#lib/admin/request-row.ts';
	import { elapsedSentence, EXPIRING_SOON_DAYS, formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Clock from '@lucide/svelte/icons/clock';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let net = $derived(
		new Intl.NumberFormat(data.locale, { signDisplay: 'exceptZero' }).format(
			data.tiles.activeGrants.net30
		)
	);

	let waitingAge = $derived.by(() => {
		const oldest = data.tiles.waiting.oldestAt;
		if (!oldest) return null;
		return elapsedSentence(oldest, {
			days: m.admin_overview_waiting_oldest,
			hours: m.admin_overview_waiting_oldest_hours,
			minutes: m.admin_overview_waiting_oldest_minutes,
			moment: m.admin_overview_waiting_oldest_moment
		});
	});

	let shown = $derived(data.attention.slice(0, 2));
	let hidden = $derived(data.attention.length - shown.length);

	const segmentHref = (value: string) => `${localizePath('/admin', data.locale)}?requests=${value}`;

	let requestColumns = $derived([
		{ key: 'requester', header: m.admin_requester() },
		{ key: 'status', header: m.admin_status() },
		{ key: 'created', header: m.admin_requested_at(), hideBelow: 'md' as const }
	]);
</script>

<PageHeader title={m.nav_overview()} />

<div class="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
	<StatCard
		data-testid="overview-tile-waiting"
		tone={data.tiles.waiting.count > 0 ? 'accent' : 'neutral'}
		icon={ArrowUpRight}
		label={m.admin_overview_waiting()}
		value={data.tiles.waiting.count}
		detail={waitingAge}
		href={localizePath('/admin/requests', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-grants"
		icon={KeyRound}
		label={m.admin_overview_grants()}
		value={data.tiles.activeGrants.count}
		detail={m.admin_overview_grants_net({ net })}
		href={localizePath('/admin/grants', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-expiring"
		icon={Clock}
		tone={data.tiles.expiring.count > 0 ? 'warn' : 'neutral'}
		label={m.admin_overview_expiring()}
		value={data.tiles.expiring.count}
		detail={data.tiles.expiring.nearest.length > 0
			? data.tiles.expiring.nearest.map((row) => row.name).join(', ')
			: null}
		href={localizePath('/admin/grants', data.locale)}
	/>
	<StatCard
		data-testid="overview-tile-blocked"
		icon={OctagonAlert}
		tone={data.tiles.blocked.count > 0 ? 'danger' : 'neutral'}
		label={m.admin_overview_blocked()}
		value={data.tiles.blocked.count}
		detail={data.tiles.blocked.count > 0 ? m.admin_overview_blocked_detail() : null}
		href={localizePath('/admin/grants', data.locale)}
	/>
</div>

<div class="mt-6" data-testid="overview-activity">
	<Panel
		title={m.admin_overview_activity()}
		description={m.admin_activity_hint({ timezone: 'UTC' })}
	>
		{#snippet actions()}
			<a
				href={localizePath('/admin/insights', data.locale)}
				class="text-sm text-ink-muted underline underline-offset-4"
			>
				{m.admin_overview_activity_more()}
			</a>
		{/snippet}
		<ActivityCharts activity={data.activity} locale={data.locale} />
	</Panel>
</div>

<div class="mt-6 grid gap-4 lg:grid-cols-2">
	<div data-testid="overview-attention">
		<Panel
			title={m.admin_overview_attention()}
			count={data.attention.length > 0 ? data.attention.length : null}
		>
			{#if data.attention.length === 0}
				<EmptyState
					data-testid="overview-attention-empty"
					message={m.admin_overview_attention_empty()}
				/>
			{:else}
				<ul class="flex flex-col gap-3">
					{#each shown as item, index (`${item.kind}-${index}`)}
						<li class="flex items-start gap-2">
							{#if item.severity === 'danger'}
								<OctagonAlert size={16} class="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
							{:else}
								<TriangleAlert size={16} class="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
							{/if}
							<span class="text-sm text-ink">
								{#if item.kind === 'blocked-grant'}
									{m.admin_overview_item_blocked({
										name: nameOf(item.names, data.locale, data.defaultLocale) ?? item.slug
									})}
								{:else if item.kind === 'events-stopped'}
									{m.admin_events_stopped()}
								{:else if item.kind === 'audit-sink-backlog'}
									{m.admin_overview_item_sink({
										date: formatDay(item.oldestAt, data.locale)
									})}
								{:else if item.kind === 'job-failing'}
									{m.admin_overview_item_job({
										job: item.job,
										date: formatDay(item.since, data.locale)
									})}
								{:else if item.kind === 'mail-undelivered'}
									{m.admin_overview_item_mail({ count: item.count })}
								{:else if item.kind === 'records-overdue'}
									{m.admin_overview_item_records({ count: item.count })}
								{:else if item.kind === 'mail-off'}
									{m.admin_overview_item_mail_off()}
								{:else if item.kind === 'agent-pending'}
									{m.admin_overview_item_agent_pending({
										host: item.clientHost,
										description: item.description
									})}
								{:else if item.kind === 'content'}
									{m.admin_overview_item_content({ count: item.count, days: EXPIRING_SOON_DAYS })}
								{:else}
									{m.admin_overview_item_expiring({
										name: item.name,
										date: formatDay(item.expiresAt, data.locale)
									})}
								{/if}
							</span>
							{#if item.href}
								<a
									href={localizePath(item.href, data.locale)}
									class="ml-auto shrink-0 text-sm text-accent underline underline-offset-4"
								>
									{m.admin_overview_attention_open()} →
								</a>
							{/if}
						</li>
					{/each}
				</ul>

				{#if hidden > 0}
					<p data-testid="overview-attention-more" class="mt-3 text-sm text-ink-muted">
						{m.admin_overview_attention_more({ count: hidden })}
					</p>
				{/if}
			{/if}
		</Panel>
	</div>

	<div data-testid="overview-portal">
		<Panel title={m.admin_overview_portal()}>
			<dl class="flex flex-col gap-2 text-sm">
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_published()}</dt>
					<dd>
						{data.portal.lastPublishedAt
							? formatDay(data.portal.lastPublishedAt, data.locale)
							: '—'}
					</dd>
				</div>
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_delivery()}</dt>
					<dd
						class={data.portal.sinkBehindSince ||
						(data.portal.eventsStopped && data.portal.sinkMode === 'on')
							? 'text-danger'
							: ''}
						data-testid="overview-archive"
					>
						{#if data.portal.sinkMode === 'off'}
							{m.admin_overview_delivery_off()}
						{:else if data.portal.sinkMode === 'unconfigured'}
							{m.admin_overview_delivery_unconfigured()}
						{:else if data.portal.eventsStopped}
							{m.admin_overview_delivery_stopped()}
						{:else if data.portal.sinkBehindSince}
							{m.admin_overview_delivery_behind({
								date: formatDay(data.portal.sinkBehindSince, data.locale)
							})}
						{:else}
							{m.admin_overview_delivery_not_behind()}
						{/if}
					</dd>
				</div>
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_untranslated()}</dt>
					<dd>{data.portal.untranslated}</dd>
				</div>
			</dl>
		</Panel>
	</div>
</div>

{#snippet requestsEmpty()}
	<EmptyState
		data-testid="overview-requests-empty"
		title={m.admin_requests_empty_title()}
		message={m.admin_requests_empty_message()}
	/>
{/snippet}

<div class="mt-6">
	<DataTable
		rows={data.requests}
		columns={requestColumns}
		testIdPrefix="overview-requests"
		segments={REQUEST_SEGMENTS.map((value) => ({
			value,
			label: REQUEST_SEGMENT_LABEL[value](),
			href: segmentHref(value)
		}))}
		activeSegment={data.segment}
		empty={data.anyRequest ? null : requestsEmpty}
		actions={(row) => [requestRowAction(row, data.locale, 'overview-requests')]}
	>
		{#snippet aside()}
			<a
				data-testid="overview-requests-all"
				href={localizePath('/admin/requests', data.locale)}
				class="text-sm text-accent underline underline-offset-4"
			>
				{m.admin_overview_all_requests()}
			</a>
		{/snippet}

		{#snippet cell(row, key)}
			{#if key === 'requester'}
				<IdentityCell
					primary={row.requesterPurged ? m.admin_request_erased_title() : row.name}
					secondary={row.requesterPurged ? null : row.company}
					name={row.name}
					email={row.requesterPurged ? null : row.email}
					href={localizePath(`/admin/requests/${row.id}`, data.locale)}
				/>
			{:else if key === 'status'}
				<RequestStateBadge
					status={row.status}
					decidedByStaffId={row.decidedByStaffId}
					closedByErasure={row.closedByErasure}
					data-testid="overview-requests-status-{row.id}"
				/>
			{:else if key === 'created'}{formatDay(row.createdAt, data.locale)}
			{/if}
		{/snippet}
	</DataTable>
</div>
