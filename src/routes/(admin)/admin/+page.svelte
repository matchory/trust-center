<script lang="ts">
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import DescriptionList from '$lib/components/ui/DescriptionList.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// Literal window values rather than importing `AnalyticsWindow` from
	// `$lib/server/analytics`: that module is server-only, and this component
	// ships to the client.
	const WINDOWS = [
		{ days: 7 as const, label: () => m.admin_dashboard_window_7() },
		{ days: 30 as const, label: () => m.admin_dashboard_window_30() },
		{ days: 90 as const, label: () => m.admin_dashboard_window_90() }
	];
</script>

<PageHeader title={data.staff.name} description={m.admin_dashboard_intro()}>
	{#snippet actions()}
		<div class="flex gap-2" data-testid="dashboard-window">
			{#each WINDOWS as w (w.days)}
				<Button
					href="{localizePath('/admin', data.locale)}?window={w.days}"
					variant={data.window === w.days ? 'primary' : 'secondary'}
					size="sm"
					data-testid="dashboard-window-{w.days}"
				>
					{w.label()}
				</Button>
			{/each}
		</div>
	{/snippet}
</PageHeader>

<div class="grid gap-4 md:grid-cols-2">
	<Panel title={m.admin_dashboard_downloads()}>
		<div class="mb-4 flex gap-2">
			<Badge tone="info">{m.admin_dashboard_downloads_public()}: {data.downloads.publicCount}</Badge
			>
			<Badge tone="neutral"
				>{m.admin_dashboard_downloads_gated()}: {data.downloads.gatedCount}</Badge
			>
		</div>
		{#if data.downloads.top.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<DescriptionList>
				{#each data.downloads.top as row (row.slug)}
					<dt>{row.slug}</dt>
					<dd>{row.count}</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>

	<Panel title={m.admin_dashboard_funnel()}>
		<DescriptionList>
			<dt>{m.admin_dashboard_funnel_submitted()}</dt>
			<dd>{data.funnel.submitted}</dd>
			<dt>{m.admin_dashboard_funnel_verified()}</dt>
			<dd>{data.funnel.verified}</dd>
			<dt>{m.admin_dashboard_funnel_approved()}</dt>
			<dd>{data.funnel.approved}</dd>
			<dt>{m.admin_dashboard_funnel_denied()}</dt>
			<dd>{data.funnel.denied}</dd>
			<dt>{m.admin_dashboard_funnel_granted()}</dt>
			<dd>{data.funnel.granted}</dd>
		</DescriptionList>
	</Panel>

	<Panel title={m.admin_dashboard_demand()}>
		{#if data.demand.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<DescriptionList>
				{#each data.demand as row (row.slug)}
					<dt>{row.slug}</dt>
					<dd>{row.requests}</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>

	<Panel title={m.admin_dashboard_companies()}>
		{#if data.companies.length === 0}
			<EmptyState message={m.admin_dashboard_empty()} />
		{:else}
			<DescriptionList>
				{#each data.companies as row (row.domain)}
					<dt>
						<a
							href={localizePath(`/admin/companies/${encodeURIComponent(row.domain)}`, data.locale)}
							class="underline underline-offset-4"
						>
							{row.domain}
						</a>
					</dt>
					<dd>
						{m.admin_dashboard_companies_requests()}: {row.requests} · {m.admin_dashboard_downloads()}:
						{row.downloads}
					</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>
</div>
