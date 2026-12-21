<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { CONTENT_SEGMENTS } from '#lib/admin-types.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { isShownControlStatus } from '#lib/content-types.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { CONTROL_STATUS_TONE, controlStatusLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['groups'][number]['controls'][number];

	const title = (row: Row) => nameOf(row.titles, data.locale, data.defaultLocale) ?? row.slug;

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
				localizePath('/admin/controls', data.locale) + (value === 'all' ? '' : `?segment=${value}`)
		}))
	);

	let query = $state('');

	// Title in every locale and the slug, as `DataTable`'s search matches.
	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (data.segment === 'published' && !row.published) return false;
		if (data.segment === 'draft' && row.published) return false;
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

	// A section's order is only submitted whole, so moves are off whenever a
	// filter hides any row; and while one does, a group with nothing left to
	// show is left out rather than drawn as a bare heading.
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
	<!-- The editor's header chip, word for word: a published control in a
	     status the portal does not show is not "published" to anyone reading it. -->
	<ContentStateBadge
		state={!row.published ? 'draft' : isShownControlStatus(row.status) ? 'published' : 'hidden'}
	/>
{/snippet}

{#snippet empty()}
	{#if total === 0}
		<!-- Only the first sentence of the copy the design gave: "they appear on
		     the portal once you publish them" is untrue of a published control
		     that is not applicable, which the portal does not list
		     (`shownControl()`). -->
		<EmptyState
			data-testid="controls-empty"
			title={m.admin_controls_empty_title()}
			message={m.admin_controls_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/controls/new', data.locale)}
				data-testid="controls-empty-create"
			>
				{m.admin_controls_empty_action()}
			</Button>
		</EmptyState>
	{:else}
		<EmptyState
			data-testid="controls-no-matches"
			message={query.trim() ? m.admin_no_matches({ query: query.trim() }) : m.admin_no_entries()}
		/>
	{/if}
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

<!-- No filters over an empty list: there is nothing for them to narrow. -->
{#if total > 0}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		<SegmentedFilter {segments} active={data.segment} testIdPrefix="controls-segment" />
		<Input
			data-testid="controls-search"
			bind:value={query}
			placeholder={m.admin_search()}
			class="w-64"
		/>
		<span class="text-sm text-ink-muted tabular">
			{m.admin_result_count({ count: shown, total })}
		</span>
	</div>
{/if}

<OrderedTable
	{sections}
	columns={[
		{ key: 'title', header: m.admin_title(), cell: titleCell },
		{ key: 'state', header: m.admin_controls_column_state(), cell: stateCell },
		{ key: 'published', header: m.admin_status(), cell: publishedCell }
	]}
	name={title}
	action="?/reorder"
	sectionField="groupId"
	testIdPrefix="control"
	{empty}
	{refused}
	{filterActive}
/>
