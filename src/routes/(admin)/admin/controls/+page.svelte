<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { CONTENT_SEGMENT_LABEL, matchesContentSegment, segmentLinks } from '#lib/admin-types.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import ListToolbar from '#lib/components/admin/ListToolbar.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { CONTROL_STATUS_TONE, controlStatusLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['groups'][number]['controls'][number];

	const title = (row: Row) => nameOf(row.titles, data.locale, data.defaultLocale) ?? row.slug;

	let segments = $derived(
		segmentLinks(CONTENT_SEGMENT_LABEL, localizePath('/admin/controls', data.locale))
	);

	let query = $state('');

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (!matchesContentSegment(row, data.segment)) return false;
		return [row.slug, ...Object.values(row.titles)].join(' ').toLowerCase().includes(needle);
	};

	let total = $derived(data.groups.reduce((sum, group) => sum + group.controls.length, 0));

	let filtered = $derived(
		data.groups.map((group) => ({
			id: group.id,
			title: group.name,
			rows: group.controls.filter(matches)
		}))
	);

	let shown = $derived(filtered.reduce((sum, section) => sum + section.rows.length, 0));

	let filterActive = $derived(shown < total);
	let sections = $derived(
		filterActive ? filtered.filter((section) => section.rows.length > 0) : filtered
	);

	let refused = $derived(form?.field === 'ids' && form?.message === 'precondition');
</script>

{#snippet titleCell(row: Row)}
	<a
		href={localizePath(`/admin/controls/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{title(row)}
	</a>
{/snippet}

{#snippet stateCell(row: Row)}
	<Badge tone={CONTROL_STATUS_TONE[row.status]}>{controlStatusLabel(row.status)}</Badge>
{/snippet}

{#snippet publishedCell(row: Row)}
	<ContentStateBadge state={!row.published ? 'draft' : row.shown ? 'published' : 'hidden'} />
{/snippet}

{#snippet empty()}
	<EmptyState
		data-testid="controls-empty"
		title={m.admin_controls_empty_title()}
		message={m.admin_controls_empty_message()}
	>
		<Button
			variant="secondary"
			href={localizePath('/admin/controls/new', data.locale)}
			data-testid="controls-empty-create"
		>
			{m.admin_controls_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

<PageHeader title={m.nav_controls()}>
	{#snippet actions()}
		<Button href={localizePath('/admin/controls/groups', data.locale)}>
			{m.admin_control_groups()}
		</Button>
		<Button
			variant="primary"
			href={localizePath('/admin/controls/new', data.locale)}
			data-testid="controls-new"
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
		count={shown}
		{total}
		testIdPrefix="controls"
	/>
{/if}

<OrderedTable
	expectedField="expectedOrder"
	{sections}
	columns={[
		{ key: 'title', header: m.admin_title(), cell: titleCell },
		{ key: 'state', header: m.admin_controls_column_state(), hideBelow: 'md', cell: stateCell },
		{ key: 'published', header: m.admin_status(), cell: publishedCell }
	]}
	name={title}
	action="?/reorder"
	sectionField="groupId"
	testIdPrefix="control"
	{empty}
	{refused}
	{filterActive}
	{query}
/>
