<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Clock from '@lucide/svelte/icons/clock';
	import { publishedState } from '#lib/admin/publishing.ts';
	import { CONTENT_SEGMENT_LABEL, matchesContentSegment, segmentLinks } from '#lib/admin-types.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import ListToolbar from '#lib/components/admin/ListToolbar.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { fileValidity, formatDay } from '#lib/format.ts';
	import { localizePath, readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['certifications'][number];

	let segments = $derived(
		segmentLinks(CONTENT_SEGMENT_LABEL, localizePath('/admin/certifications', data.locale))
	);

	let query = $state('');

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (!matchesContentSegment(row, data.segment)) return false;
		return [row.framework, row.issuer ?? '', row.slug].join(' ').toLowerCase().includes(needle);
	};

	let total = $derived(data.certifications.length);
	let rows = $derived(data.certifications.filter(matches));

	let filterActive = $derived(rows.length < total);

	let sections = $derived([{ id: 'certifications', title: '', rows }]);

	let refused = $derived(form?.field === 'ids' && form?.message === 'precondition');

	const stateOf = (row: Row) =>
		publishedState(row.published, readableIn(row.scopeLocales, data.locales, data.defaultLocale));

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
	<EmptyState
		data-testid="certifications-empty"
		title={m.admin_certifications_empty_title()}
		message={m.admin_certifications_empty_message()}
	>
		<Button
			variant="secondary"
			href={localizePath('/admin/certifications/new', data.locale)}
			data-testid="certifications-empty-create"
		>
			{m.admin_certifications_empty_action()}
		</Button>
	</EmptyState>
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

{#if total > 0}
	<ListToolbar
		{segments}
		active={data.segment}
		bind:query
		count={rows.length}
		{total}
		testIdPrefix="certifications"
	/>
{/if}

<OrderedTable
	expectedField="expectedOrder"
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
	{query}
/>
