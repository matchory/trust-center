<script lang="ts">
	import { UPDATE_SEGMENTS, type UpdateSegment } from '#lib/admin/updates.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { formatDay, formatMinute } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = PageData['posts'][number];

	const SEGMENT_LABEL: Record<UpdateSegment, () => string> = {
		all: m.admin_filter_all,
		published: m.admin_content_state_published,
		scheduled: m.admin_update_segment_scheduled,
		draft: m.admin_content_state_draft
	};

	// Links, as every pill group in the console is (`SegmentedFilter` says why);
	// each keeps the other filter's choice.
	const href = (segment: string, kind: string | null) => {
		const params = new URLSearchParams();
		if (segment !== 'all') params.set('segment', segment);
		if (kind) params.set('kind', kind);
		const query = params.toString();
		return localizePath('/admin/updates', data.locale) + (query ? `?${query}` : '');
	};

	let segments = $derived(
		UPDATE_SEGMENTS.map((value) => ({
			value,
			label: SEGMENT_LABEL[value](),
			count: data.counts[value],
			href: href(value, data.kind)
		}))
	);

	let kinds = $derived([
		{ value: 'all', label: m.admin_update_kind_all(), href: href(data.segment, null) },
		...UPDATE_KINDS.map((value) => ({
			value,
			label: updateKindLabel(value),
			href: href(data.segment, value)
		}))
	]);

	// The kind's word too, so typing "Sicherheitshinweis" finds the advisories.
	const searchText = (row: Row) =>
		[row.slug, ...Object.values(row.titles), updateKindLabel(row.kind)].join(' ');
</script>

{#snippet titleCell(row: Row)}
	<a
		href={localizePath(`/admin/updates/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{row.title}
	</a>
{/snippet}

{#snippet kindCell(row: Row)}
	<span class="text-ink-muted">{updateKindLabel(row.kind)}</span>
{/snippet}

{#snippet dateCell(row: Row)}
	<span class="text-ink-muted tabular">
		{row.publishedAt ? formatMinute(row.publishedAt, data.locale) : ''}
	</span>
{/snippet}

{#snippet announcesCell(row: Row)}
	<!-- What the subprocessor list's notice warnings read, said per name. -->
	<ul class="grid gap-0.5 text-sm text-ink-muted">
		{#each row.announces as item (item.name)}
			<li>
				{item.direction === 'removed'
					? m.admin_update_announced_item_removed({ name: item.name })
					: m.admin_update_announced_item_added({ name: item.name })}
			</li>
		{/each}
	</ul>
{/snippet}

{#snippet statusCell(row: Row)}
	<!-- The editor's header chip, with the day a scheduled one appears: the
	     date column, which has its time, is not drawn on a phone. -->
	<ContentStateBadge
		state={row.state}
		date={row.publishedAt ? formatDay(row.publishedAt, data.locale) : ''}
	/>
{/snippet}

{#snippet empty()}
	<EmptyState
		data-testid="updates-empty"
		title={m.admin_updates_empty_title()}
		message={m.admin_updates_empty_message()}
	>
		<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
		<Button
			variant="secondary"
			href={localizePath('/admin/updates/new', data.locale)}
			data-testid="updates-empty-create"
		>
			{m.admin_updates_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

<PageHeader title={m.nav_updates()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/updates/new', data.locale)}
			data-testid="updates-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<!-- No filters over an empty list: there is nothing for them to narrow. -->
{#if data.total > 0}
	<SegmentedFilter
		segments={kinds}
		active={data.kind ?? 'all'}
		testIdPrefix="updates-kind"
		class="mb-3"
	/>
{/if}

<DataTable
	rows={data.posts}
	columns={[
		{ key: 'title', header: m.admin_title(), cell: titleCell, sortValue: (row) => row.title },
		{ key: 'kind', header: m.admin_kind(), cell: kindCell, hideBelow: 'md' },
		{
			key: 'publishedAt',
			header: m.admin_update_column_date(),
			cell: dateCell,
			hideBelow: 'md',
			sortValue: (row) => row.publishedAt?.getTime() ?? Number.MAX_SAFE_INTEGER
		},
		{
			key: 'announces',
			header: m.admin_update_column_announces(),
			cell: announcesCell,
			hideBelow: 'lg'
		},
		{ key: 'status', header: m.admin_status(), cell: statusCell }
	]}
	testIdPrefix="updates"
	{searchText}
	segments={data.total > 0 ? segments : null}
	activeSegment={data.segment}
	empty={data.total === 0 ? empty : null}
/>
