<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import ActivityCharts from '#lib/components/charts/ActivityCharts.svelte';
	import CategoryColumns from '#lib/components/charts/CategoryColumns.svelte';
	import ChartLegend from '#lib/components/charts/ChartLegend.svelte';
	import ChartView from '#lib/components/charts/ChartView.svelte';
	import BarList from '#lib/components/charts/BarList.svelte';
	import Heatmap from '#lib/components/charts/Heatmap.svelte';
	import Meter from '#lib/components/charts/Meter.svelte';
	import Sparkline from '#lib/components/charts/Sparkline.svelte';
	import { bucketDays } from '#lib/components/charts/time.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import StatCard from '#lib/components/ui/StatCard.svelte';
	import { relativeTrend, shareTrend } from '#lib/admin/trend.ts';
	import { scopeTierLabel } from '#lib/admin/words.ts';
	import { DOCUMENT_TIERS, type DocumentTier } from '#lib/content-types.ts';
	import { formatCount, formatDay, formatDuration, formatShare } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import {
		dayIn,
		DEFAULT_TIMEZONE,
		DEFAULT_WINDOW,
		drillParams,
		hasFilters,
		INSIGHT_WINDOWS,
		insightParams,
		isTimeZone,
		PARAMS,
		type InsightQuery,
		type RequestDrill
	} from '#lib/insights.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const STORED_ZONE = 'insights-timezone';

	let query = $derived(data.query);
	let now = $derived(data.headline);
	let then = $derived(data.headline.previous);
	let timezone = $derived(query.timezone);
	let ranged = $derived(Boolean(query.from));

	const page = () => localizePath('/admin/insights', data.locale);
	const address = (next: InsightQuery, compare = data.compare) => {
		const params = insightParams(next, compare).toString();
		return params ? `${page()}?${params}` : page();
	};
	const csv = (metric: string) =>
		`${localizePath(`/admin/insights/export/${metric}`, data.locale)}?${insightParams(query)}`;

	let zones: string[] = $state([]);
	let yours: string | null = $state(null);
	let offered = $derived(yours !== null && yours !== timezone ? yours : null);
	let listed = $derived([
		...new Set([DEFAULT_TIMEZONE, timezone, ...(yours ? [yours] : []), ...zones])
	]);

	// UTC is left out of an address, so only a bare one takes the reader's last choice: any other is a
	// link, and shows everybody the same figures.
	onMount(() => {
		zones = Intl.supportedValuesOf('timeZone');
		const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const stored = localStorage.getItem(STORED_ZONE);
		if (stored === null) {
			if (isTimeZone(browser) && browser !== DEFAULT_TIMEZONE) yours = browser;
		} else if (location.search === '' && stored !== timezone && isTimeZone(stored)) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(address({ ...query, timezone: stored }), { replaceState: true });
		}
	});

	const remember = (zone: string) => localStorage.setItem(STORED_ZONE, zone);

	function apply(event: SubmitEvent) {
		event.preventDefault();
		const form = new FormData(event.currentTarget as HTMLFormElement);
		const params = new URLSearchParams();
		for (const [key, value] of form) {
			if (typeof value === 'string' && value.trim() !== '') params.set(key, value.trim());
		}
		const zone = params.get(PARAMS.timezone) ?? DEFAULT_TIMEZONE;
		remember(zone);
		if (zone === DEFAULT_TIMEZONE) params.delete(PARAMS.timezone);
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(params.size > 0 ? `${page()}?${params}` : page());
	}

	const tierName = (tier: DocumentTier) =>
		tier === 'public' ? m.admin_dashboard_downloads_public() : scopeTierLabel(tier);

	const toRequests = (drill: RequestDrill, narrowed: InsightQuery = query) =>
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		goto(`${localizePath('/admin/requests', data.locale)}?${drillParams(narrowed, drill)}`);

	// Calendar days of the timezone, each as its UTC midnight, as the buckets are.
	let shown = $derived({
		from: new Date(query.from ?? dayIn(new Date(data.period.from), timezone)),
		to: new Date(query.to ?? dayIn(new Date(data.period.to), timezone))
	});

	// The audit log cannot tell a requester's company, so a download leads there only without one.
	let downloadsListed = $derived(data.auditLog && !query.company && !query.label);
	function toDownloads(only: { days?: { from: string; to: string }; documentId?: string }) {
		const params = new URLSearchParams({ action: 'document.downloaded', since: data.period.from });
		if (only.days) {
			params.set('from', only.days.from);
			params.set('to', only.days.to);
		} else if (query.to) {
			params.set('to', query.to);
		}
		if (timezone !== DEFAULT_TIMEZONE) params.set('tz', timezone);
		const documentId = only.documentId ?? query.documentId;
		if (documentId) params.set('document', documentId);
		if (query.tier) params.set('tier', query.tier);
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		return goto(`${localizePath('/admin/audit', data.locale)}?${params}`);
	}

	const counted = (body: string, testId: string, before: string | null = null) => ({
		title: m.admin_chart_how(),
		body:
			before === null
				? body
				: `${body}\n${m.admin_insights_before({ value: before, days: data.period.days })}`,
		'data-testid': testId
	});

	const rate = (period: { decided: number; approved: number }) =>
		period.decided > 0 ? period.approved / period.decided : null;
	const shareText = (share: number | null) =>
		share === null ? null : formatShare(share, data.locale);
	const waitText = (seconds: number | null) =>
		seconds === null ? null : formatDuration(seconds, data.locale);
	const count = (value: number) => formatCount(value, data.locale);

	// Days still to come would make every total look like a fall.
	let unfinished = $derived(query.to !== undefined && query.to >= dayIn(new Date(), timezone));
	const totalTrend = (total: number, before: number) =>
		unfinished ? null : relativeTrend(total, before, 'up', data.locale);

	let requestTrend = $derived(
		data.activity.requests.map((row) => ({
			start: row.start,
			value: row.approved + row.denied + row.open
		}))
	);
	let downloadTrend = $derived(
		data.activity.downloads.map((row) => ({ start: row.start, value: row.gated + row.public }))
	);

	const STEPS = [
		{ key: 'submitted', label: m.admin_dashboard_funnel_submitted },
		{ key: 'verified', label: m.admin_dashboard_funnel_verified },
		{ key: 'approved', label: m.admin_dashboard_funnel_approved },
		{ key: 'downloaded', label: m.admin_insights_funnel_downloaded }
	] as const;

	let funnelRows = $derived(
		STEPS.flatMap((step) => {
			const value = data.funnel[step.key];
			return value === null ? [] : [{ ...step, value }];
		}).map((step, index, steps) => {
			const { value } = step;
			const above = index > 0 ? steps[index - 1]!.value : 0;
			const earlier = data.funnel.previous?.[step.key] ?? undefined;
			return {
				key: step.key as string,
				label: step.label(),
				value,
				earlier,
				note:
					above > 0
						? m.admin_insights_funnel_step({ share: formatShare(value / above, data.locale) })
						: null
			};
		})
	);

	const BINS = [
		m.admin_insights_bin_hour,
		m.admin_insights_bin_hours,
		m.admin_insights_bin_day,
		m.admin_insights_bin_days,
		m.admin_insights_bin_week,
		m.admin_insights_bin_longer
	];
	let bins = $derived(
		data.decisions.bins.map((bin, index) => ({ label: BINS[index]!(), value: bin.count }))
	);
	let decided = $derived(data.decisions.byRule + data.decisions.byStaff);

	// 2024-01-01 was a Monday.
	const weekday = (index: number) =>
		new Intl.DateTimeFormat(data.locale, { weekday: 'long', timeZone: 'UTC' }).format(
			Date.UTC(2024, 0, 1 + index)
		);
	const hour = (value: number) => `${String(value).padStart(2, '0')}:00`;

	let busiest = $derived(
		Math.max(1, ...data.companies.flatMap((row) => [row.requests, row.downloads]))
	);
	const documentRows = (rows: PageData['downloads']) =>
		rows.map((row) => ({
			key: row.documentId,
			label: row.title ?? row.slug ?? m.admin_dashboard_deleted_document(),
			value: row.count
		}));
	const ranking = (rows: PageData['downloads'], counted: string) => ({
		head: [m.admin_insights_filter_document(), counted],
		rows: documentRows(rows).map((row) => [row.label, count(row.value)])
	});

	let unitHint = $derived(
		{
			day: m.admin_activity_hint,
			week: m.admin_activity_hint_week,
			month: m.admin_activity_hint_month
		}[data.activity.unit]({ timezone })
	);
	let periodLine = $derived(
		query.from && query.to
			? m.admin_insights_period_range({
					from: formatDay(new Date(query.from), data.locale),
					to: formatDay(new Date(query.to), data.locale),
					timezone
				})
			: m.admin_insights_period_window({ days: data.period.days, timezone })
	);
</script>

<PageHeader title={m.nav_insights()} description={periodLine}>
	{#snippet actions()}
		<div class="flex flex-wrap gap-2" data-testid="dashboard-window">
			{#each INSIGHT_WINDOWS as days (days)}
				<Button
					href={address({ ...query, window: days, from: undefined, to: undefined })}
					variant={!ranged && query.window === days ? 'primary' : 'secondary'}
					size="sm"
					data-testid="dashboard-window-{days}"
				>
					{m.admin_dashboard_window({ days })}
				</Button>
			{/each}
			<Button
				href={address(query, !data.compare)}
				variant={data.compare ? 'secondary' : 'ghost'}
				size="sm"
				aria-current={data.compare ? 'true' : undefined}
				data-testid="insights-compare"
			>
				{#if data.compare}<Check class="size-4" aria-hidden="true" />{/if}
				{m.admin_insights_compare()}
			</Button>
		</div>
	{/snippet}
</PageHeader>

<!-- Known only once the page has started, so it takes no line of its own. -->
{#snippet timezoneOffer()}
	{#if offered}
		<a
			href={address({ ...query, timezone: offered })}
			class="text-sm text-ink-muted underline underline-offset-4"
			data-testid="insights-timezone-yours"
			onclick={() => remember(offered)}
		>
			{m.admin_insights_timezone_use({ timezone: offered })}
		</a>
	{/if}
{/snippet}

{#snippet filterHelp()}
	<dl class="grid gap-1.5 text-ink-muted [&_dt]:font-medium [&_dt]:text-ink">
		<div>
			<dt>
				{m.admin_insights_filter_company()}{#if data.labels.length > 0}, {m.admin_insights_filter_label()}{/if}
			</dt>
			<dd>{m.admin_insights_filters_how_requester()}</dd>
		</div>
		<div>
			<dt>{m.admin_insights_filter_document()}</dt>
			<dd>{m.admin_insights_filters_how_document()}</dd>
		</div>
		<div>
			<dt>{m.admin_tier()}</dt>
			<dd>{m.admin_insights_filters_how_tier()}</dd>
		</div>
	</dl>
{/snippet}

<form method="GET" action={page()} class="mb-4" onsubmit={apply} data-testid="insights-filters">
	<Panel
		title={m.admin_insights_filters()}
		actions={timezoneOffer}
		help={{
			title: m.admin_insights_filters_how(),
			body: filterHelp,
			'data-testid': 'insights-filters-how'
		}}
	>
		{#if !ranged && query.window !== DEFAULT_WINDOW}
			<input type="hidden" name={PARAMS.window} value={query.window} />
		{/if}
		{#if !data.compare}<input type="hidden" name={PARAMS.compare} value="off" />{/if}
		<div class="flex flex-wrap items-end gap-3 text-sm">
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_from()}</span>
				<Input
					type="date"
					name={PARAMS.from}
					value={query.from ?? ''}
					data-testid="insights-from"
				/>
			</label>
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_to()}</span>
				<Input type="date" name={PARAMS.to} value={query.to ?? ''} data-testid="insights-to" />
			</label>
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_insights_timezone()}</span>
				<Select name={PARAMS.timezone} class="max-w-56 min-w-56" data-testid="insights-timezone">
					{#each listed as zone (zone)}
						<option value={zone} selected={zone === timezone}>{zone}</option>
					{/each}
				</Select>
			</label>
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_insights_filter_company()}</span>
				<Input
					name={PARAMS.company}
					value={query.company ?? ''}
					list="insights-companies-known"
					autocomplete="off"
					data-testid="insights-company"
				/>
				<datalist id="insights-companies-known">
					{#each data.companies as row (row.domain)}<option value={row.domain}></option>{/each}
				</datalist>
			</label>
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_insights_filter_document()}</span>
				<Select name={PARAMS.documentId} data-testid="insights-document">
					<option value="">{m.admin_insights_filter_any()}</option>
					{#each data.documents as doc (doc.id)}
						<option value={doc.id} selected={doc.id === query.documentId}>{doc.title}</option>
					{/each}
				</Select>
			</label>
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_tier()}</span>
				<Select name={PARAMS.tier} data-testid="insights-tier">
					<option value="">{m.admin_insights_filter_any()}</option>
					{#each DOCUMENT_TIERS as tier (tier)}
						<option value={tier} selected={tier === query.tier}>{tierName(tier)}</option>
					{/each}
				</Select>
			</label>
			{#if data.labels.length > 0}
				<label class="flex flex-col gap-1">
					<span class="text-ink-muted">{m.admin_insights_filter_label()}</span>
					<Select name={PARAMS.label} data-testid="insights-label">
						<option value="">{m.admin_insights_filter_any()}</option>
						{#each data.labels as label (label.key)}
							<option value={label.key} selected={label.key === query.label}>{label.name}</option>
						{/each}
					</Select>
				</label>
			{/if}
			<Button data-testid="insights-apply">{m.admin_audit_apply()}</Button>
			{#if ranged || hasFilters(query) || timezone !== DEFAULT_TIMEZONE}
				<a
					href={page()}
					class="px-1 py-1 underline"
					data-testid="insights-clear"
					onclick={() => remember(DEFAULT_TIMEZONE)}
				>
					{m.admin_audit_clear()}
				</a>
			{/if}
		</div>
	</Panel>
</form>

<div class="grid gap-4 [&>*]:min-w-0">
	<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
		<StatCard
			data-testid="insights-requests"
			label={m.admin_activity_requests()}
			value={count(now.requests)}
			trend={then && totalTrend(now.requests, then.requests)}
			help={counted(
				m.admin_insights_how_total_requests(),
				'insights-requests-how',
				then && count(then.requests)
			)}
		>
			<div class="-mx-5 mt-auto -mb-5">
				<Sparkline
					rows={requestTrend}
					unit={data.activity.unit}
					locale={data.locale}
					label={m.admin_activity_requests()}
				/>
			</div>
		</StatCard>
		<StatCard
			data-testid="insights-approval"
			label={m.admin_insights_approval_rate()}
			value={shareText(rate(now)) ?? '–'}
			trend={then && shareTrend(rate(now), rate(then), null)}
			help={counted(
				m.admin_insights_how_approval(),
				'insights-approval-how',
				then && shareText(rate(then))
			)}
		>
			<div class="mt-auto grid gap-1.5">
				<Meter share={rate(now) ?? 0} rest="track" />
				<span class="text-sm text-ink-muted">
					{m.admin_insights_approval_detail({ approved: now.approved, decided: now.decided })}
				</span>
			</div>
		</StatCard>
		<StatCard
			data-testid="insights-decision-time"
			label={m.admin_insights_decision_time()}
			value={waitText(now.medianDecisionSeconds) ?? '–'}
			trend={then &&
				relativeTrend(now.medianDecisionSeconds, then.medianDecisionSeconds, 'down', data.locale)}
			help={counted(
				m.admin_insights_how_decision_time(),
				'insights-decision-time-how',
				then && waitText(then.medianDecisionSeconds)
			)}
		/>
		<StatCard
			data-testid="insights-downloads"
			label={m.admin_activity_downloads()}
			value={count(now.downloads)}
			trend={then && totalTrend(now.downloads, then.downloads)}
			help={counted(
				m.admin_insights_how_total_downloads(),
				'insights-downloads-how',
				then && count(then.downloads)
			)}
		>
			<div class="-mx-5 mt-auto -mb-5">
				<Sparkline
					rows={downloadTrend}
					unit={data.activity.unit}
					locale={data.locale}
					label={m.admin_activity_downloads()}
				/>
			</div>
		</StatCard>
	</div>

	<Panel title={m.admin_activity_title()} description={unitHint}>
		<ActivityCharts
			activity={data.activity}
			grants={data.grants.buckets}
			locale={data.locale}
			views={{
				requests: {
					csv: csv('requests'),
					onpick: (row) => toRequests({ bucket: row.start })
				},
				downloads: {
					csv: csv('downloads'),
					onpick: downloadsListed
						? (row) => toDownloads({ days: bucketDays(row.start, data.activity.unit, shown) })
						: null
				},
				grants: { csv: csv('grants') }
			}}
		/>
	</Panel>

	<div class="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
		<Panel
			title={m.admin_dashboard_funnel()}
			help={counted(m.admin_insights_how_funnel(), 'view-funnel-how')}
			description={m.admin_insights_funnel_hint()}
		>
			<ChartView
				label={m.admin_dashboard_funnel()}
				figures={{
					head: [
						m.admin_dashboard_funnel(),
						m.admin_activity_requests(),
						...(data.funnel.previous ? [m.admin_insights_table_before()] : [])
					],
					rows: funnelRows.map((row) => [
						row.label,
						count(row.value),
						...(row.earlier === undefined ? [] : [count(row.earlier)])
					])
				}}
				csv={csv('funnel')}
				data-testid="view-funnel"
			>
				<BarList
					rows={funnelRows}
					locale={data.locale}
					label={m.admin_dashboard_funnel()}
					strong
					onpick={(row) =>
						toRequests(row.key === 'submitted' ? {} : { stage: row.key as RequestDrill['stage'] })}
					data-testid="dashboard-funnel"
				/>
				{#if data.funnel.previous}
					<p class="text-sm text-ink-muted" data-testid="funnel-before">
						{m.admin_insights_table_before()}:
						{funnelRows.map((row) => `${row.label} ${count(row.earlier ?? 0)}`).join(' · ')}
					</p>
				{/if}
			</ChartView>
		</Panel>

		<Panel
			title={m.admin_insights_decisions()}
			help={counted(m.admin_insights_how_decisions(), 'view-decisions-how')}
			description={m.admin_insights_decisions_hint()}
		>
			{#if decided === 0}
				<EmptyState message={m.admin_dashboard_empty()} />
			{:else}
				<ChartView
					label={m.admin_insights_decisions()}
					figures={{
						head: [m.admin_insights_decisions(), m.admin_activity_requests()],
						rows: [
							...bins.map((bin) => [bin.label, count(bin.value)]),
							[m.admin_insights_by_staff(), count(data.decisions.byStaff)],
							[m.admin_insights_by_rule(), count(data.decisions.byRule)]
						]
					}}
					csv={csv('decisions')}
					data-testid="view-decisions"
				>
					<div class="grid gap-6">
						<CategoryColumns
							columns={bins}
							locale={data.locale}
							label={m.admin_insights_decisions()}
							onpick={(index) => toRequests({ wait: index })}
							data-testid="insights-decisions"
						/>
						<div class="grid gap-2">
							<Meter share={data.decisions.byStaff / decided} rest="part" />
							<ChartLegend
								items={[
									{
										label: m.admin_insights_by_staff(),
										tone: 'accent',
										value: count(data.decisions.byStaff)
									},
									{
										label: m.admin_insights_by_rule(),
										tone: 'tint',
										value: count(data.decisions.byRule)
									}
								]}
							/>
						</div>
					</div>
				</ChartView>
			{/if}
		</Panel>
	</div>

	<Panel
		title={m.admin_insights_arrivals()}
		help={counted(m.admin_insights_how_arrivals({ timezone }), 'view-arrivals-how')}
		description={m.admin_insights_arrivals_hint({ timezone })}
	>
		<ChartView
			label={m.admin_insights_arrivals()}
			figures={{
				head: ['', ...Array.from({ length: 24 }, (_, index) => hour(index))],
				rows: data.arrivals.map((row, index) => [weekday(index), ...row.map(count)])
			}}
			csv={csv('arrivals')}
			data-testid="view-arrivals"
		>
			<Heatmap
				grid={data.arrivals}
				locale={data.locale}
				label={m.admin_insights_arrivals()}
				onpick={(cell) => toRequests(cell)}
				data-testid="insights-arrivals"
			/>
		</ChartView>
	</Panel>

	<div class="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
		<Panel
			title={m.admin_insights_top_downloads()}
			help={counted(m.admin_insights_how_top_downloads(), 'view-top-downloads-how')}
		>
			{#if data.downloads.length === 0}
				<EmptyState message={m.admin_dashboard_empty()} />
			{:else}
				<ChartView
					label={m.admin_insights_top_downloads()}
					figures={ranking(data.downloads, m.admin_activity_downloads())}
					csv={csv('top-downloads')}
					data-testid="view-top-downloads"
				>
					<BarList
						label={m.admin_insights_top_downloads()}
						rows={documentRows(data.downloads)}
						locale={data.locale}
						onpick={downloadsListed ? (row) => toDownloads({ documentId: row.key }) : null}
						data-testid="insights-top-downloads"
					/>
				</ChartView>
			{/if}
		</Panel>

		<Panel
			title={m.admin_dashboard_demand()}
			help={counted(m.admin_insights_how_demand(), 'view-demand-how')}
		>
			{#if data.demand.length === 0}
				<EmptyState message={m.admin_dashboard_empty()} />
			{:else}
				<ChartView
					label={m.admin_dashboard_demand()}
					figures={ranking(data.demand, m.admin_activity_requests())}
					csv={csv('demand')}
					data-testid="view-demand"
				>
					<BarList
						label={m.admin_dashboard_demand()}
						rows={documentRows(data.demand)}
						locale={data.locale}
						onpick={(row) => toRequests({}, { ...query, documentId: row.key })}
						data-testid="insights-demand"
					/>
				</ChartView>
			{/if}
		</Panel>
	</div>

	<Panel
		title={m.admin_dashboard_companies()}
		help={counted(m.admin_insights_how_companies(), 'view-companies-how')}
	>
		{#if data.companies.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<ChartView
				label={m.admin_dashboard_companies()}
				figures={{ head: [], rows: [] }}
				csv={csv('companies')}
				toggle={false}
				data-testid="view-companies"
			>
				<table class="w-full text-sm" data-testid="insights-companies">
					<thead class="text-left text-xs text-ink-muted">
						<tr class="border-b border-line">
							<th scope="col" class="py-3 pr-5 font-medium">{m.admin_domain()}</th>
							<th scope="col" class="w-16 px-5 py-3 font-medium sm:w-[30%]">
								{m.admin_dashboard_companies_requests()}
							</th>
							<th scope="col" class="w-16 py-3 pl-5 font-medium sm:w-[30%]">
								{m.admin_dashboard_downloads()}
							</th>
						</tr>
					</thead>
					<tbody>
						{#each data.companies as row (row.domain)}
							<tr class="border-b border-line last:border-0">
								<th scope="row" class="py-2.5 pr-5 text-left font-normal">
									<a
										href={localizePath(
											`/admin/companies/${encodeURIComponent(row.domain)}`,
											data.locale
										)}
										class="wrap-anywhere underline underline-offset-4"
									>
										{row.domain}
									</a>
								</th>
								{#each [row.requests, row.downloads] as value, index (index)}
									<td class="py-2.5 {index === 0 ? 'px-5' : 'pl-5'}">
										<div class="flex items-center gap-3">
											<span class="w-8 shrink-0 text-right tabular">{count(value)}</span>
											<div class="hidden grow sm:block"><Meter share={value / busiest} /></div>
										</div>
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</ChartView>
		{/if}
	</Panel>
</div>
