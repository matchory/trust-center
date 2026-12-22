<script lang="ts">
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
	import { elapsedParts, formatDate } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Clock from '@lucide/svelte/icons/clock';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// Signed, because "+3" and "-3" are different news and a bare 3 is neither.
	// Through `Intl` rather than a hand-written '+', so a German console reads
	// right.
	let net = $derived(
		new Intl.NumberFormat(data.locale, { signDisplay: 'exceptZero' }).format(
			data.tiles.activeGrants.net30
		)
	);

	// §8.1's sub-line is "age of the oldest", and A1 draws it as `2 d 4 h`. It
	// rendered a *date* until phase 6 — which answers a different question, and
	// the one an operator is least likely to be asking of a queue.
	let waitingAge = $derived.by(() => {
		const oldest = data.tiles.waiting.oldestAt;
		if (!oldest) return null;
		const { days, hours, minutes } = elapsedParts(oldest);
		// Below an hour in minutes: "0 h" read as a request that had not waited at all.
		if (days > 0) return m.admin_overview_waiting_oldest({ days, hours });
		if (hours > 0) return m.admin_overview_waiting_oldest_hours({ hours });
		return minutes > 0
			? m.admin_overview_waiting_oldest_minutes({ minutes })
			: m.admin_overview_waiting_oldest_moment();
	});

	// The panel shows two and collapses the rest (spec §8.2). The ranking is the
	// registry's, not this page's — it sorted before returning, so the two
	// cannot disagree about what "top" means.
	let shown = $derived(data.attention.slice(0, 2));
	let hidden = $derived(data.attention.length - shown.length);

	// `localizePath` then the query string, never `resolve`: `/de/admin` is not
	// a route id, because `hooks.ts`'s reroute strips the prefix.
	const segmentHref = (value: string) => `${localizePath('/admin', data.locale)}?requests=${value}`;

	// `admin_requested_at`, the same label the queue's own column carries — two
	// screens naming one column differently is how a reader concludes they show
	// different things.
	let requestColumns = $derived([
		{ key: 'requester', header: m.admin_requester() },
		{ key: 'status', header: m.admin_status() },
		{ key: 'created', header: m.admin_requested_at(), hideBelow: 'md' as const }
	]);
</script>

<!-- The tone is each tile's *severity*, not its subject (see `StatCard`): A1
     fills the tile carrying work and tints the two that report a problem. A
     tinted tile reporting zero is an alarm about nothing, so both fall back to
     neutral at a count of nil. -->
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

<div class="mt-6 grid gap-4 lg:grid-cols-2">
	<!-- The test id lives on a wrapper: `Panel` takes named props only and
	     spreads no rest attributes, so one written on the component would be
	     dropped silently. -->
	<div data-testid="overview-attention">
		<Panel
			title={m.admin_overview_attention()}
			count={data.attention.length > 0 ? data.attention.length : null}
		>
			{#if data.attention.length === 0}
				<!-- A1's own line, and it is a sentence rather than a zero: "nothing
				     here means nothing is blocked" is what an operator needs told. -->
				<EmptyState
					data-testid="overview-attention-empty"
					message={m.admin_overview_attention_empty()}
				/>
			{:else}
				<ul class="flex flex-col gap-3">
					{#each shown as item, index (`${item.kind}-${index}`)}
						<!-- A1's row: the severity as a glyph, the sentence, and the way
						     out on the right. It was a bare underlined sentence until
						     phase 6, which made every item look the same weight and put
						     the only action behind the whole line.
						     `tone decides the shape` (phase 4's rule, `NOTICE-GLYPH-
						     COLLISION`): danger takes the octagon, warn the triangle. -->
						<li class="flex items-start gap-2">
							{#if item.severity === 'danger'}
								<OctagonAlert size={16} class="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
							{:else}
								<TriangleAlert size={16} class="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
							{/if}
							<span class="text-sm text-ink">
								<!-- Translated here, by `kind`, because the registry returns a
								     key and its parameters rather than a rendered string: a
								     server module calling m.*() renders in the base locale, so
								     a German console would read English (spec §8.2). -->
								{#if item.kind === 'blocked-grant'}
									{m.admin_overview_item_blocked({
										name: nameOf(item.names, data.locale, data.defaultLocale) ?? item.slug
									})}
								{:else if item.kind === 'audit-sink-backlog'}
									{m.admin_overview_item_sink({
										date: formatDate(item.oldestAt, data.locale)
									})}
								{:else if item.kind === 'mail-off'}
									{m.admin_overview_item_mail_off()}
								{:else if item.kind === 'agent-pending'}
									{m.admin_overview_item_agent_pending({
										host: item.clientHost,
										description: item.description
									})}
								{:else}
									{m.admin_overview_item_expiring({
										name: item.name,
										date: formatDate(item.expiresAt, data.locale)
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
							? formatDate(data.portal.lastPublishedAt, data.locale)
							: '—'}
					</dd>
				</div>
				<div class="flex justify-between gap-4">
					<dt class="text-ink-muted">{m.admin_overview_delivery()}</dt>
					<dd
						class={data.portal.sinkBehindSince ? 'text-danger' : ''}
						data-testid="overview-archive"
					>
						{#if data.portal.sinkMode === 'off'}
							{m.admin_overview_delivery_off()}
						{:else if data.portal.sinkMode === 'unconfigured'}
							{m.admin_overview_delivery_unconfigured()}
						{:else if data.portal.sinkBehindSince}
							{m.admin_overview_delivery_behind({
								date: formatDate(data.portal.sinkBehindSince, data.locale)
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

<!-- The queue's own empty state, while no request exists at all. -->
{#snippet requestsEmpty()}
	<EmptyState
		data-testid="overview-requests-empty"
		title={m.admin_requests_empty_title()}
		message={m.admin_requests_empty_message()}
	/>
{/snippet}

<div class="mt-6">
	<!-- `segments` is `DataTable`'s own, built in phase 1 for this table: "A1's
	     embedded table has none; A2 and A4 do". A `SegmentedFilter` beside the
	     table would have been a second copy of what the component renders, and
	     would have put the pills outside the test-id prefix that names them.

	     No `searchText`, so no search box (spec §8.4): this is the newest few
	     rows as a glance, and a filter here would be a weaker copy of the
	     queue's own. "All requests →" is the way out. -->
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
			<!-- A1 puts the way out on the same line as the segments and the count,
			     inside the panel header — not on a line of its own above it. -->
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
					primary={row.email}
					secondary={row.company}
					name={row.name}
					href={localizePath(`/admin/requests/${row.id}`, data.locale)}
				/>
			{:else if key === 'status'}
				<RequestStateBadge
					status={row.status}
					decidedByStaffId={row.decidedByStaffId}
					data-testid="overview-requests-status-{row.id}"
				/>
			{:else if key === 'created'}{formatDate(row.createdAt, data.locale)}
			{/if}
		{/snippet}
	</DataTable>
</div>
