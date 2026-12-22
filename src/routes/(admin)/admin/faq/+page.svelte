<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { CONTENT_SEGMENTS } from '#lib/admin-types.ts';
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
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['categories'][number]['answers'][number];

	const question = (row: Row) => nameOf(row.questions, data.locale, data.defaultLocale) ?? row.slug;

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
			href: localizePath('/admin/faq', data.locale) + (value === 'all' ? '' : `?segment=${value}`)
		}))
	);

	let query = $state('');

	// The question in every locale and the slug, as `DataTable`'s search matches.
	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (data.segment === 'published' && !row.published) return false;
		if (data.segment === 'draft' && row.published) return false;
		return [row.slug, ...Object.values(row.questions)].join(' ').toLowerCase().includes(needle);
	};

	let total = $derived(data.categories.reduce((sum, category) => sum + category.answers.length, 0));

	let filtered = $derived(
		data.categories.map((category) => ({
			id: category.id,
			title: category.name,
			rows: category.answers.filter(matches)
		}))
	);

	let shown = $derived(filtered.reduce((sum, section) => sum + section.rows.length, 0));

	// A section's order is only submitted whole, so moves are off whenever a
	// filter hides any row; and while one does, a category with nothing left to
	// show is left out rather than drawn as a bare heading.
	let filterActive = $derived(shown < total);
	let sections = $derived(
		filterActive ? filtered.filter((section) => section.rows.length > 0) : filtered
	);

	let refused = $derived(form?.field === 'ids' && form?.message === 'precondition');

	// When it was last read, in words a list can hold: the editor's rail says
	// the rest (outcomes, citations, length).
	const review = (row: Row) => {
		if (row.reviewedAt === null) return { text: m.admin_faq_review_never(), warn: true };
		const date = formatDay(row.reviewedAt, data.locale);
		if (row.freshness === 'stale') return { text: m.admin_faq_review_stale({ date }), warn: true };
		if (row.freshness === 'due') return { text: m.admin_faq_review_due({ date }), warn: true };
		if (row.changedSinceReview) return { text: m.admin_faq_review_changed({ date }), warn: true };
		return { text: m.admin_faq_review_fresh({ date }), warn: false };
	};
</script>

{#snippet questionCell(row: Row)}
	<a
		href={localizePath(`/admin/faq/${row.id}`, data.locale)}
		class="font-medium underline underline-offset-4"
	>
		{question(row)}
	</a>
{/snippet}

{#snippet tierCell(row: Row)}
	<span class="text-ink-muted">{tierLabel(row.tier, 'list')}</span>
{/snippet}

{#snippet reviewCell(row: Row)}
	{@const state = review(row)}
	<span class={state.warn ? 'text-warn' : 'text-ink-muted'}>{state.text}</span>
{/snippet}

{#snippet statusCell(row: Row)}
	<!-- The editor's header chip, word for word: the FAQ page lists published
	     public answers only, so "published" alone would be untrue of the rest. -->
	<ContentStateBadge state={row.contentState} />
{/snippet}

{#snippet empty()}
	{#if data.categories.length === 0}
		<!-- An answer belongs to a category, so the first action is to make one. -->
		<EmptyState
			data-testid="faq-empty"
			title={m.admin_faq_empty_title()}
			message={m.admin_faq_empty_no_categories()}
		>
			<Button
				variant="secondary"
				href={localizePath('/admin/faq/categories', data.locale)}
				data-testid="faq-empty-categories"
			>
				{m.admin_faq_empty_categories_action()}
			</Button>
		</EmptyState>
	{:else}
		<EmptyState
			data-testid="faq-empty"
			title={m.admin_faq_empty_title()}
			message={m.admin_faq_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/faq/new', data.locale)}
				data-testid="faq-empty-create"
			>
				{m.admin_faq_empty_action()}
			</Button>
		</EmptyState>
	{/if}
{/snippet}

<PageHeader title={m.nav_faq()}>
	{#snippet actions()}
		<Button href={localizePath('/admin/faq/attention', data.locale)} data-testid="faq-attention">
			{m.admin_attention()}
		</Button>
		<Button href={localizePath('/admin/faq/import', data.locale)} data-testid="faq-import">
			{m.admin_import()}
		</Button>
		<Button href={localizePath('/admin/faq/categories', data.locale)}>
			{m.admin_categories()}
		</Button>
		<Button
			variant="primary"
			href={localizePath('/admin/faq/new', data.locale)}
			data-testid="faq-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<!-- No filters over an empty list: there is nothing for them to narrow. -->
{#if total > 0}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		<SegmentedFilter {segments} active={data.segment} testIdPrefix="faq-segment" />
		<Input
			data-testid="faq-search"
			value={query}
			oninput={(event) => (query = event.currentTarget.value)}
			type="search"
			placeholder={m.admin_search()}
			aria-label={m.admin_search()}
			class="w-64 max-w-full"
		/>
		<span class="text-sm text-ink-muted tabular">
			{m.admin_result_count({ count: shown, total })}
		</span>
	</div>
{/if}

<OrderedTable
	expectedField="expectedOrder"
	{sections}
	columns={[
		{ key: 'question', header: m.admin_question(), cell: questionCell },
		// On a phone the question and its chip are what fits; the editor says the rest.
		{ key: 'tier', header: m.admin_tier(), cell: tierCell, hideBelow: 'md' },
		{ key: 'review', header: m.admin_faq_column_review(), cell: reviewCell, hideBelow: 'md' },
		{ key: 'status', header: m.admin_status(), cell: statusCell }
	]}
	name={question}
	action="?/reorder"
	sectionField="categoryId"
	testIdPrefix="faq"
	{empty}
	{refused}
	{filterActive}
	{query}
/>
