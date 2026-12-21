<script lang="ts">
	import { CircleAlert, Clock } from '@lucide/svelte';
	import { certificationShownIn, certificationState } from '#lib/admin/certifications.ts';
	import { CONTENT_SEGMENTS } from '#lib/admin-types.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { fileValidity, formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['certifications'][number];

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
				localizePath('/admin/certifications', data.locale) +
				(value === 'all' ? '' : `?segment=${value}`)
		}))
	);

	let query = $state('');

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (data.segment === 'published' && !row.published) return false;
		if (data.segment === 'draft' && row.published) return false;
		return [row.framework, row.issuer ?? '', row.slug].join(' ').toLowerCase().includes(needle);
	};

	let total = $derived(data.certifications.length);
	let rows = $derived(data.certifications.filter(matches));

	// The order is only submitted whole, so moves are off whenever a filter
	// hides any row.
	let filterActive = $derived(rows.length < total);

	// One untitled section: certifications have no parent, and the order is
	// the whole list's.
	let sections = $derived([{ id: 'certifications', title: '', rows }]);

	let refused = $derived(form?.field === 'ids' && form?.message === 'precondition');

	const stateOf = (row: Row) =>
		certificationState(
			row.published,
			certificationShownIn(row.scopeLocales, data.locales, data.defaultLocale)
		);

	// The validity the portal's pill shows, said only where it needs attention:
	// a current certificate is the plain date.
	const VALIDITY = {
		expired: { tone: 'danger', icon: CircleAlert, label: m.documents_status_expired },
		expiring: { tone: 'warn', icon: Clock, label: m.documents_status_expiring },
		'not-yet-valid': { tone: 'neutral', icon: null, label: m.documents_status_not_yet_valid }
	} as const;
</script>

{#snippet frameworkCell(row: Row)}
	<a
		href={localizePath(`/admin/certifications/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{row.framework}
	</a>
{/snippet}

{#snippet issuerCell(row: Row)}
	{row.issuer ?? ''}
{/snippet}

{#snippet validityCell(row: Row)}
	{@const validity = fileValidity(row)}
	<span class="flex flex-wrap items-center gap-2">
		{#if row.validUntil}<span class="tabular">{formatDay(row.validUntil, data.locale)}</span>{/if}
		{#if validity !== 'current'}
			{@const pill = VALIDITY[validity]}
			<Badge tone={pill.tone} icon={pill.icon}>{pill.label()}</Badge>
		{/if}
	</span>
{/snippet}

{#snippet stateCell(row: Row)}
	<ContentStateBadge state={stateOf(row)} />
{/snippet}

{#snippet empty()}
	{#if total === 0}
		<EmptyState
			data-testid="certifications-empty"
			title={m.admin_certifications_empty_title()}
			message={m.admin_certifications_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/certifications/new', data.locale)}
				data-testid="certifications-empty-create"
			>
				{m.admin_certifications_empty_action()}
			</Button>
		</EmptyState>
	{:else}
		<EmptyState
			data-testid="certifications-no-matches"
			message={query.trim() ? m.admin_no_matches({ query: query.trim() }) : m.admin_no_entries()}
		/>
	{/if}
{/snippet}

<PageHeader title={m.nav_certifications()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/certifications/new', data.locale)}
			data-testid="certifications-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<!-- No filters over an empty list: there is nothing for them to narrow. -->
{#if total > 0}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		<SegmentedFilter {segments} active={data.segment} testIdPrefix="certifications-segment" />
		<Input
			data-testid="certifications-search"
			bind:value={query}
			placeholder={m.admin_search()}
			class="w-64"
		/>
		<span class="text-sm text-ink-muted tabular">
			{m.admin_result_count({ count: rows.length, total })}
		</span>
	</div>
{/if}

<OrderedTable
	{sections}
	columns={[
		{ key: 'framework', header: m.admin_framework(), cell: frameworkCell },
		{ key: 'issuer', header: m.admin_issuer(), cell: issuerCell, hideBelow: 'md' },
		{ key: 'validity', header: m.admin_valid_until(), cell: validityCell, hideBelow: 'sm' },
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
	name={(row) => row.framework}
	action="?/reorder"
	testIdPrefix="certification"
	{empty}
	{refused}
	{filterActive}
/>
