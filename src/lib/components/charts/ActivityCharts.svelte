<script lang="ts">
	import { formatCount } from '#lib/format.ts';
	import type { ChartState } from 'layerchart';
	import type { BucketUnit } from '#lib/time-buckets.ts';
	import HelpTip from '#lib/components/ui/HelpTip.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import ChartLegend from './ChartLegend.svelte';
	import ChartView from './ChartView.svelte';
	import { library } from './library.svelte.ts';
	import { seriesFigures } from './time';
	import { seriesTotal, type Series, type SeriesRow } from './series';
	import TimeArea from './TimeArea.svelte';
	import TimeColumns from './TimeColumns.svelte';

	let {
		activity,
		grants = null,
		views = null,
		locale
	}: {
		activity: { unit: BucketUnit; requests: readonly SeriesRow[]; downloads: readonly SeriesRow[] };
		/** With grants the charts are stacked over one time axis; without, they sit side by side. */
		grants?: readonly { start: string; started: number; ended: number }[] | null;
		/** Per chart: its file and where a column leads. */
		views?: Record<Kind, View> | null;
		locale: string;
	} = $props();

	type Kind = 'requests' | 'downloads' | 'grants';
	type View = { csv: string; onpick?: ((row: SeriesRow) => void) | null };

	const HOW: Record<Kind, () => string> = {
		requests: m.admin_insights_how_requests,
		downloads: m.admin_insights_how_downloads,
		grants: m.admin_insights_how_grants
	};

	const REQUESTS: Series[] = [
		{ key: 'approved', label: m.admin_dashboard_funnel_approved(), tone: 'accent' },
		{ key: 'denied', label: m.admin_dashboard_funnel_denied(), tone: 'muted' },
		{ key: 'open', label: m.admin_activity_undecided(), tone: 'quiet' }
	];
	const DOWNLOADS: Series[] = [
		{ key: 'gated', label: m.admin_dashboard_downloads_gated(), tone: 'accent' },
		{ key: 'public', label: m.admin_dashboard_downloads_public(), tone: 'tint' }
	];
	const GRANTS: Series[] = [
		{ key: 'started', label: m.admin_insights_grants_started(), tone: 'accent' },
		{ key: 'ended', label: m.admin_insights_grants_ended(), tone: 'muted' }
	];

	let grantRows = $derived(
		grants?.map((row) => ({ ...row, ended: row.ended === 0 ? 0 : -row.ended })) ?? null
	);

	// By index: the columns are placed by bucket start as text, the area by date.
	let group = $derived(
		library.parts
			? new library.parts.ChartGroupState({
					series: false,
					pointer: { match: 'index', tooltip: false }
				})
			: undefined
	);

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	type Context = ChartState<any, any, any>;
	let requestChart: Context | undefined = $state();
	let downloadChart: Context | undefined = $state();
	let grantChart: Context | undefined = $state();

	const legend = (series: Series[], rows: readonly SeriesRow[]) =>
		series.map(({ key, label, tone }) => ({
			key,
			label,
			tone,
			value: formatCount(seriesTotal(rows, key), locale)
		}));
</script>

{#snippet heading(
	key: Kind,
	label: string,
	series: Series[],
	rows: readonly SeriesRow[],
	context: Context | undefined
)}
	<div class="flex items-start gap-3 [&>button]:-my-0.5">
		<div class="flex min-w-0 grow flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
			<h3 class="text-sm font-medium text-ink">{label}</h3>
			<ChartLegend items={legend(series, rows)} {context} />
		</div>
		<HelpTip about={label} title={m.admin_chart_how()} body={HOW[key]()} data-testid="{key}-how" />
	</div>
{/snippet}

{#snippet viewed(
	key: Kind,
	label: string,
	series: Series[],
	rows: readonly SeriesRow[],
	chart: import('svelte').Snippet
)}
	{#if views}
		<ChartView
			{label}
			figures={seriesFigures(rows, series, activity.unit, locale)}
			csv={views[key].csv}
			data-testid="view-{key}"
		>
			{@render chart()}
		</ChartView>
	{:else}
		{@render chart()}
	{/if}
{/snippet}

<div class="grid gap-x-8 gap-y-6 [&>*]:min-w-0 {grantRows ? '' : 'md:grid-cols-2'}">
	<div class="grid gap-2">
		{@render heading(
			'requests',
			m.admin_activity_requests(),
			REQUESTS,
			activity.requests,
			requestChart
		)}
		{#snippet requests()}
			<TimeColumns
				rows={activity.requests}
				series={REQUESTS}
				unit={activity.unit}
				{locale}
				label={m.admin_activity_requests()}
				timeAxis={!grantRows}
				onpick={views?.requests.onpick}
				{group}
				bind:context={requestChart}
				data-testid="activity-requests"
			/>
		{/snippet}
		{@render viewed('requests', m.admin_activity_requests(), REQUESTS, activity.requests, requests)}
	</div>
	<div class="grid gap-2">
		{@render heading(
			'downloads',
			m.admin_activity_downloads(),
			DOWNLOADS,
			activity.downloads,
			downloadChart
		)}
		{#snippet downloads()}
			<TimeArea
				rows={activity.downloads}
				series={DOWNLOADS}
				unit={activity.unit}
				{locale}
				label={m.admin_activity_downloads()}
				timeAxis={!grantRows}
				onpick={views?.downloads.onpick}
				{group}
				bind:context={downloadChart}
				data-testid="activity-downloads"
			/>
		{/snippet}
		{@render viewed(
			'downloads',
			m.admin_activity_downloads(),
			DOWNLOADS,
			activity.downloads,
			downloads
		)}
	</div>
	{#if grantRows}
		<div class="grid gap-2">
			{@render heading('grants', m.admin_insights_grants(), GRANTS, grantRows, grantChart)}
			{#snippet granted()}
				<TimeColumns
					rows={grantRows}
					series={GRANTS}
					unit={activity.unit}
					{locale}
					label={m.admin_insights_grants()}
					diverging
					{group}
					bind:context={grantChart}
					data-testid="activity-grants"
				/>
			{/snippet}
			{@render viewed('grants', m.admin_insights_grants(), GRANTS, grantRows, granted)}
		</div>
	{/if}
</div>
