<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { CONTENT_SEGMENT_LABEL, matchesContentSegment, segmentLinks } from '#lib/admin-types.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import ListToolbar from '#lib/components/admin/ListToolbar.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['categories'][number]['answers'][number];

	const question = (row: Row) => nameOf(row.questions, data.locale, data.defaultLocale) ?? row.slug;

	let segments = $derived(
		segmentLinks(CONTENT_SEGMENT_LABEL, localizePath('/admin/faq', data.locale))
	);

	let query = $state('');

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (!matchesContentSegment(row, data.segment)) return false;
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

	let filterActive = $derived(shown < total);
	let sections = $derived(
		filterActive ? filtered.filter((section) => section.rows.length > 0) : filtered
	);

	let refused = $derived(
		form?.field === 'ids' &&
			(form.message !== 'too-many' || m.admin_reorder_too_many({ max: data.orderMax }))
	);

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
	<ContentStateBadge state={row.contentState} />
{/snippet}

{#snippet empty()}
	{#if data.categories.length === 0}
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

{#if total > 0}
	<ListToolbar
		{segments}
		active={data.segment}
		bind:query
		count={shown}
		{total}
		testIdPrefix="faq"
	/>
{/if}

<OrderedTable
	expectedField="expectedOrder"
	{sections}
	columns={[
		{ key: 'question', header: m.admin_question(), cell: questionCell },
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
