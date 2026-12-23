<script lang="ts">
	import ActivityCharts from '#lib/components/charts/ActivityCharts.svelte';
	import CategoryColumns from '#lib/components/charts/CategoryColumns.svelte';
	import ChartLegend from '#lib/components/charts/ChartLegend.svelte';
	import BarList from '#lib/components/charts/BarList.svelte';
	import Heatmap from '#lib/components/charts/Heatmap.svelte';
	import Meter from '#lib/components/charts/Meter.svelte';
	import Sparkline from '#lib/components/charts/Sparkline.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import StatCard from '#lib/components/ui/StatCard.svelte';
	import { ANALYTICS_WINDOWS } from '#lib/analytics-types.ts';
	import { formatCount, formatDuration, formatShare } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let now = $derived(data.headline.current);
	let then = $derived(data.headline.previous);

	const before = (value: string | null) =>
		value === null ? null : m.admin_insights_before({ value, days: data.window });
	const rate = (period: typeof now) =>
		period.decided > 0 ? formatShare(period.approved / period.decided, data.locale) : null;
	const wait = (period: typeof now) =>
		period.medianDecisionSeconds === null
			? null
			: formatDuration(period.medianDecisionSeconds, data.locale);

	let requestTrend = $derived(
		data.activity.requests.map((row) => ({
			start: row.start,
			value: row.approved + row.denied + row.open
		}))
	);
	let downloadTrend = $derived(
		data.activity.downloads.map((row) => ({ start: row.start, value: row.gated + row.open }))
	);

	let funnelRows = $derived(
		[
			{ key: 'submitted', label: m.admin_dashboard_funnel_submitted() },
			{ key: 'verified', label: m.admin_dashboard_funnel_verified() },
			{ key: 'approved', label: m.admin_dashboard_funnel_approved() },
			{ key: 'downloaded', label: m.admin_insights_funnel_downloaded() }
		].map((step, index, steps) => {
			const value = data.funnel[step.key as keyof typeof data.funnel];
			const above = index > 0 ? data.funnel[steps[index - 1]!.key as keyof typeof data.funnel] : 0;
			return {
				...step,
				value,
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
	let decided = $derived(data.decisions.byRule + data.decisions.byStaff);

	let busiest = $derived(
		Math.max(1, ...data.companies.flatMap((row) => [row.requests, row.downloads]))
	);
	const documentRows = (rows: { slug: string; name: string | null }[], counts: number[]) =>
		rows.map((row, index) => ({
			key: row.slug,
			label: row.name ?? m.admin_dashboard_deleted_document(),
			value: counts[index]!
		}));
</script>

<PageHeader title={m.nav_insights()}>
	{#snippet actions()}
		<div class="flex gap-2" data-testid="dashboard-window">
			{#each ANALYTICS_WINDOWS as days (days)}
				<Button
					href="{localizePath('/admin/insights', data.locale)}?window={days}"
					variant={data.window === days ? 'primary' : 'secondary'}
					size="sm"
					data-testid="dashboard-window-{days}"
				>
					{m.admin_dashboard_window({ days })}
				</Button>
			{/each}
		</div>
	{/snippet}
</PageHeader>

<div class="grid gap-4 [&>*]:min-w-0">
	<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
		<StatCard
			data-testid="insights-requests"
			label={m.admin_activity_requests()}
			value={formatCount(now.requests, data.locale)}
			detail={before(formatCount(then.requests, data.locale))}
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
			value={rate(now) ?? '–'}
			detail={before(rate(then))}
		>
			<div class="mt-auto grid gap-1.5">
				<Meter share={now.decided > 0 ? now.approved / now.decided : 0} rest="track" />
				<span class="text-sm text-ink-muted">
					{m.admin_insights_approval_detail({ approved: now.approved, decided: now.decided })}
				</span>
			</div>
		</StatCard>
		<StatCard
			data-testid="insights-decision-time"
			label={m.admin_insights_decision_time()}
			value={wait(now) ?? '–'}
			detail={before(wait(then))}
		/>
		<StatCard
			data-testid="insights-downloads"
			label={m.admin_activity_downloads()}
			value={formatCount(now.downloads, data.locale)}
			detail={before(formatCount(then.downloads, data.locale))}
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

	<Panel
		title={m.admin_activity_title()}
		description={data.activity.unit === 'week'
			? m.admin_activity_hint_week()
			: m.admin_activity_hint()}
	>
		<ActivityCharts activity={data.activity} grants={data.grants.buckets} locale={data.locale} />
	</Panel>

	<div class="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
		<Panel title={m.admin_dashboard_funnel()} description={m.admin_insights_funnel_hint()}>
			<BarList
				rows={funnelRows}
				locale={data.locale}
				label={m.admin_dashboard_funnel()}
				strong
				data-testid="dashboard-funnel"
			/>
		</Panel>

		<Panel title={m.admin_insights_decisions()} description={m.admin_insights_decisions_hint()}>
			{#if decided === 0}
				<EmptyState message={m.admin_dashboard_empty()} />
			{:else}
				<div class="grid gap-6">
					<CategoryColumns
						columns={data.decisions.bins.map((value, index) => ({
							label: BINS[index]!(),
							value
						}))}
						locale={data.locale}
						label={m.admin_insights_decisions()}
						data-testid="insights-decisions"
					/>
					<div class="grid gap-2">
						<Meter share={data.decisions.byStaff / decided} rest="part" />
						<ChartLegend
							items={[
								{
									label: m.admin_insights_by_staff(),
									tone: 'accent',
									value: formatCount(data.decisions.byStaff, data.locale)
								},
								{
									label: m.admin_insights_by_rule(),
									tone: 'tint',
									value: formatCount(data.decisions.byRule, data.locale)
								}
							]}
						/>
					</div>
				</div>
			{/if}
		</Panel>
	</div>

	<Panel title={m.admin_insights_arrivals()} description={m.admin_insights_arrivals_hint()}>
		<Heatmap
			grid={data.arrivals}
			locale={data.locale}
			label={m.admin_insights_arrivals()}
			data-testid="insights-arrivals"
		/>
	</Panel>

	<div class="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
		<Panel title={m.admin_insights_top_downloads()}>
			{#if data.downloads.length === 0}
				<EmptyState message={m.admin_dashboard_empty()} />
			{:else}
				<BarList
					label={m.admin_insights_top_downloads()}
					rows={documentRows(
						data.downloads,
						data.downloads.map((row) => row.count)
					)}
					locale={data.locale}
				/>
			{/if}
		</Panel>

		<Panel title={m.admin_dashboard_demand()}>
			{#if data.demand.length === 0}
				<EmptyState message={m.admin_dashboard_empty()} />
			{:else}
				<BarList
					label={m.admin_dashboard_demand()}
					rows={documentRows(
						data.demand,
						data.demand.map((row) => row.requests)
					)}
					locale={data.locale}
				/>
			{/if}
		</Panel>
	</div>

	<Panel title={m.admin_dashboard_companies()} flush={data.companies.length > 0}>
		{#if data.companies.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<table class="w-full text-sm" data-testid="insights-companies">
				<thead class="text-left text-xs text-ink-muted">
					<tr class="border-b border-line">
						<th scope="col" class="px-5 py-3 font-medium">{m.admin_domain()}</th>
						<th scope="col" class="w-16 px-5 py-3 font-medium sm:w-[30%]">
							{m.admin_dashboard_companies_requests()}
						</th>
						<th scope="col" class="w-16 px-5 py-3 font-medium sm:w-[30%]">
							{m.admin_dashboard_downloads()}
						</th>
					</tr>
				</thead>
				<tbody>
					{#each data.companies as row (row.domain)}
						<tr class="border-b border-line last:border-0">
							<th scope="row" class="px-5 py-2.5 text-left font-normal">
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
								<td class="px-5 py-2.5">
									<div class="flex items-center gap-3">
										<span class="w-8 shrink-0 text-right tabular">
											{formatCount(value, data.locale)}
										</span>
										<div class="hidden grow sm:block"><Meter share={value / busiest} /></div>
									</div>
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</Panel>
</div>
