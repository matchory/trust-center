<script lang="ts">
	import ActivityCharts from '#lib/components/charts/ActivityCharts.svelte';
	import CategoryBars from '#lib/components/charts/CategoryBars.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { ANALYTICS_WINDOWS } from '#lib/analytics-types.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const RANKING = 'grid gap-2 text-sm';
	const RANKING_ROW = 'flex items-baseline justify-between gap-4';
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

<div class="mb-4">
	<Panel title={m.admin_activity_title()} description={m.admin_activity_hint()}>
		<ActivityCharts activity={data.activity} locale={data.locale} />
	</Panel>
</div>

<div class="grid gap-4 md:grid-cols-2 [&>*]:min-w-0">
	<Panel title={m.admin_dashboard_downloads()}>
		<div class="mb-4 flex gap-2">
			<Badge tone="info">
				{m.admin_dashboard_downloads_public()}: {data.downloads.publicCount}
			</Badge>
			<Badge tone="neutral">
				{m.admin_dashboard_downloads_gated()}: {data.downloads.gatedCount}
			</Badge>
		</div>
		{#if data.downloads.top.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<ol class={RANKING}>
				{#each data.downloads.top as row (row.slug)}
					<li class={RANKING_ROW}>
						<span class="min-w-0 wrap-anywhere">
							{row.name ?? m.admin_dashboard_deleted_document()}
						</span>
						<span class="shrink-0 text-ink-muted tabular">{row.count}</span>
					</li>
				{/each}
			</ol>
		{/if}
	</Panel>

	<Panel title={m.admin_dashboard_funnel()}>
		<CategoryBars
			rows={[
				{ label: m.admin_dashboard_funnel_submitted(), value: data.funnel.submitted },
				{ label: m.admin_dashboard_funnel_verified(), value: data.funnel.verified },
				{ label: m.admin_dashboard_funnel_approved(), value: data.funnel.approved },
				{ label: m.admin_dashboard_funnel_denied(), value: data.funnel.denied },
				{ label: m.admin_dashboard_funnel_granted(), value: data.funnel.granted }
			]}
			locale={data.locale}
			label={m.admin_dashboard_funnel()}
			valueLabel={m.admin_dashboard_companies_requests()}
			data-testid="dashboard-funnel"
		/>
	</Panel>

	<Panel title={m.admin_dashboard_demand()}>
		{#if data.demand.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<ol class={RANKING}>
				{#each data.demand as row (row.slug)}
					<li class={RANKING_ROW}>
						<span class="min-w-0 wrap-anywhere">
							{row.name ?? m.admin_dashboard_deleted_document()}
						</span>
						<span class="shrink-0 text-ink-muted tabular">{row.requests}</span>
					</li>
				{/each}
			</ol>
		{/if}
	</Panel>

	<Panel title={m.admin_dashboard_companies()}>
		{#if data.companies.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<ol class={RANKING}>
				{#each data.companies as row (row.domain)}
					<li class={RANKING_ROW}>
						<a
							href={localizePath(`/admin/companies/${encodeURIComponent(row.domain)}`, data.locale)}
							class="min-w-0 wrap-anywhere underline underline-offset-4"
						>
							{row.domain}
						</a>
						<span class="shrink-0 text-ink-muted tabular">
							{m.admin_dashboard_companies_requests()}: {row.requests}, {m.admin_dashboard_downloads()}:
							{row.downloads}
						</span>
					</li>
				{/each}
			</ol>
		{/if}
	</Panel>
</div>
