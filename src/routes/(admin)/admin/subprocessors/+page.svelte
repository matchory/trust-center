<script lang="ts">
	import { Megaphone } from '@lucide/svelte';
	import { subprocessorShownIn, subprocessorState } from '#lib/admin/subprocessors.ts';
	import { CONTENT_SEGMENTS } from '#lib/admin-types.ts';
	import VendorLogo from '#lib/components/VendorLogo.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['subprocessors'][number];

	const SEGMENT_LABEL = {
		all: m.admin_filter_all,
		published: m.admin_content_state_published,
		draft: m.admin_content_state_draft
	};

	// Links, as every pill group in the console is (`SegmentedFilter` says why);
	// the load only reads which one is active, and the rows are filtered here.
	let segments = $derived(
		CONTENT_SEGMENTS.map((value) => ({
			value,
			label: SEGMENT_LABEL[value](),
			href:
				localizePath('/admin/subprocessors', data.locale) +
				(value === 'all' ? '' : `?segment=${value}`)
		}))
	);

	let query = $state('');

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (data.segment === 'published' && !row.published) return false;
		if (data.segment === 'draft' && row.published) return false;
		return [row.name, row.legalEntity, row.domain ?? '', row.purpose ?? '', row.country, row.slug]
			.join(' ')
			.toLowerCase()
			.includes(needle);
	};

	let total = $derived(data.subprocessors.length);
	let rows = $derived(data.subprocessors.filter(matches));

	// The order is only submitted whole, so moves are off whenever a filter
	// hides any row.
	let filterActive = $derived(rows.length < total);

	// One untitled section: subprocessors have no parent, and the order is the
	// whole list's.
	let sections = $derived([{ id: 'subprocessors', title: '', rows }]);

	let refused = $derived(form?.field === 'ids' && form?.message === 'precondition');

	const stateOf = (row: Row) =>
		subprocessorState(
			row,
			subprocessorShownIn(row.translatedLocales, data.locales, data.defaultLocale)
		);
</script>

{#snippet nameCell(row: Row)}
	<span class="flex items-center gap-3">
		<VendorLogo url={row.logoUrl} name={row.name} />
		<span class="grid min-w-0 gap-0.5">
			<a
				href={localizePath(`/admin/subprocessors/${row.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{row.name}
			</a>
			{#if row.domain}<span class="text-sm text-ink-muted">{row.domain}</span>{/if}
			{#if !row.logoUrl}
				<span class="text-xs text-ink-muted" data-testid="subprocessor-no-logo-{row.slug}">
					{m.admin_subprocessor_no_logo()}
				</span>
			{/if}
		</span>
	</span>
{/snippet}

{#snippet purposeCell(row: Row)}
	<span class="line-clamp-2">{row.purpose ?? ''}</span>
{/snippet}

{#snippet countryCell(row: Row)}
	<span class="whitespace-nowrap">{row.country}</span>
{/snippet}

{#snippet sinceCell(row: Row)}
	<span class="grid gap-0.5 tabular">
		{#if row.startedAt}<span>{formatDay(row.startedAt, data.locale)}</span>{/if}
		{#if row.endedAt}
			<span class="text-sm text-ink-muted">
				{m.subprocessors_until({ date: formatDay(row.endedAt, data.locale) })}
			</span>
		{/if}
	</span>
{/snippet}

{#snippet stateCell(row: Row)}
	<span class="flex flex-wrap items-center gap-2">
		<ContentStateBadge
			state={stateOf(row)}
			date={row.startedAt ? formatDay(row.startedAt, data.locale) : ''}
		/>
		{#if row.coverage}
			<!-- Advisory only: it does not block publishing a subprocessor, because
			     the system does not know the contract and must not pretend to
			     (spec §7, P4.9). -->
			<Badge tone="warn" icon={Megaphone} data-testid="subprocessor-notice-{row.slug}">
				{row.coverage === 'removal-unannounced'
					? m.subprocessors_notice_removal()
					: m.subprocessors_notice_addition()}
			</Badge>
		{/if}
	</span>
{/snippet}

{#snippet empty()}
	<EmptyState
		data-testid="subprocessors-empty"
		title={m.admin_subprocessors_empty_title()}
		message={m.admin_subprocessors_empty_message()}
	>
		<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
		<Button
			variant="secondary"
			href={localizePath('/admin/subprocessors/new', data.locale)}
			data-testid="subprocessors-empty-create"
		>
			{m.admin_subprocessors_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

<PageHeader title={m.nav_subprocessors()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/subprocessors/new', data.locale)}
			data-testid="subprocessors-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<!-- No filters over an empty list: there is nothing for them to narrow. -->
{#if total > 0}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		<SegmentedFilter {segments} active={data.segment} testIdPrefix="subprocessors-segment" />
		<Input
			data-testid="subprocessors-search"
			value={query}
			oninput={(event) => (query = event.currentTarget.value)}
			placeholder={m.admin_search()}
			class="w-64"
		/>
		<span class="text-sm text-ink-muted tabular">
			{m.admin_result_count({ count: rows.length, total })}
		</span>
	</div>
{/if}

<OrderedTable
	expectedField="expectedOrder"
	{sections}
	columns={[
		{ key: 'name', header: m.admin_name(), cell: nameCell },
		{ key: 'purpose', header: m.subprocessors_purpose(), cell: purposeCell, hideBelow: 'lg' },
		{ key: 'country', header: m.subprocessors_country(), cell: countryCell, hideBelow: 'md' },
		{ key: 'since', header: m.admin_subprocessor_col_start(), cell: sinceCell, hideBelow: 'sm' },
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
	name={(row) => row.name}
	action="?/reorder"
	testIdPrefix="subprocessor"
	{empty}
	{refused}
	{filterActive}
	{query}
/>
