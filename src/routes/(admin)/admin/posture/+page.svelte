<script lang="ts">
	import {
		postureLinkSummary,
		postureShownIn,
		postureState,
		postureStatusLabel
	} from '#lib/admin/posture.ts';
	import { CONTENT_SEGMENTS } from '#lib/admin-types.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { MAX_PUBLIC_POSTURE_STATEMENTS } from '#lib/content-types.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['statements'][number];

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
				localizePath('/admin/posture', data.locale) + (value === 'all' ? '' : `?segment=${value}`)
		}))
	);

	let query = $state('');

	const nameOf = (row: Row) => row.label ?? m.admin_posture_no_label();

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (data.segment === 'published' && !row.published) return false;
		if (data.segment === 'draft' && row.published) return false;
		return [row.label ?? '', row.slug].join(' ').toLowerCase().includes(needle);
	};

	let total = $derived(data.statements.length);
	let rows = $derived(data.statements.filter(matches));
	let shownCount = $derived(data.statements.filter((row) => row.published).length);

	// Both sections are posted whole, so moves are off whenever a filter hides
	// any row.
	let filterActive = $derived(rows.length < total);

	// Published means shown (spec "Posture statements: published means
	// shown"): the first section is the home page, in its order, and moving a
	// statement into it or out of it publishes or withdraws it.
	let sections = $derived([
		{
			id: 'shown',
			title: m.admin_posture_section_shown({
				count: shownCount,
				max: MAX_PUBLIC_POSTURE_STATEMENTS
			}),
			name: m.admin_posture_section_shown_name(),
			rows: rows.filter((row) => row.published)
		},
		{
			id: 'hidden',
			title: m.admin_posture_section_hidden(),
			rows: rows.filter((row) => !row.published)
		}
	]);

	const linked = {
		fields: { shown: 'shown', hidden: 'hidden' },
		capacity: { shown: MAX_PUBLIC_POSTURE_STATEMENTS },
		full: () => m.admin_posture_full({ max: MAX_PUBLIC_POSTURE_STATEMENTS }),
		moveInto: {
			shown: () => m.admin_posture_move_shown(),
			hidden: () => m.admin_posture_move_hidden()
		},
		emptySection: {
			shown: () => m.admin_posture_section_shown_empty(),
			hidden: () => m.admin_posture_section_hidden_empty()
		}
	};

	let refused = $derived(form?.field === 'shown' && form?.message === 'precondition');
	// A list sent past six: the table refuses that move before posting it, so
	// this is the operation's count (its bound on `shown`), in the same words.
	let overfull = $derived(form?.field === 'shown' && form?.message === 'too-many');

	const shownIn = (row: Row) => postureShownIn(row.textLocales, data.locales, data.defaultLocale);

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	/**
	 * The languages a statement has no text in, and what that does on the
	 * home page there: without text in the default language it is skipped and
	 * takes no place; with it, that text stands in. Nothing for a complete one.
	 */
	function missingNote(row: Row): string | null {
		const missing = data.locales.filter((locale) => !row.textLocales.includes(locale));
		if (missing.length === 0) return null;
		if (!row.published) return m.admin_posture_missing({ languages: languages(missing) });
		const skipped = data.locales.filter((locale) => !shownIn(row).includes(locale));
		if (skipped.length > 0) {
			return m.admin_posture_missing_skipped({ languages: languages(skipped) });
		}
		return m.admin_posture_missing_fallback({
			languages: languages(missing),
			language: languageName(data.defaultLocale, data.locale)
		});
	}
</script>

{#snippet labelCell(row: Row)}
	{@const note = missingNote(row)}
	<span class="grid gap-0.5">
		<a
			href={localizePath(`/admin/posture/${row.id}`, data.locale)}
			class="font-medium underline underline-offset-4"
		>
			{nameOf(row)}
		</a>
		{#if note}
			<span class="text-sm text-ink-muted" data-testid="posture-missing-{row.id}">{note}</span>
		{/if}
	</span>
{/snippet}

{#snippet statusCell(row: Row)}
	{row.status === 'none' ? '' : postureStatusLabel(row.status)}
{/snippet}

{#snippet linkCell(row: Row)}
	{row.linkKind === 'none' ? '' : postureLinkSummary(row, data.documentTitles, data.locale)}
{/snippet}

{#snippet stateCell(row: Row)}
	<ContentStateBadge state={postureState(row.published, shownIn(row))} />
{/snippet}

{#snippet empty()}
	<EmptyState
		data-testid="posture-empty"
		title={m.admin_posture_empty_title()}
		message={m.admin_posture_empty_message()}
	>
		<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
		<Button
			variant="secondary"
			href={localizePath('/admin/posture/new', data.locale)}
			data-testid="posture-empty-create"
		>
			{m.admin_posture_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

<!-- The intro names the sections, so it waits for a list that has them; the
     empty state says what statements are for. -->
<PageHeader
	title={m.nav_posture()}
	description={total > 0 ? m.admin_posture_intro({ max: MAX_PUBLIC_POSTURE_STATEMENTS }) : null}
>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/posture/new', data.locale)}
			data-testid="posture-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<!-- No filters over an empty list: there is nothing for them to narrow. -->
{#if total > 0}
	<div class="flex flex-wrap items-center gap-3 pb-3">
		<SegmentedFilter {segments} active={data.segment} testIdPrefix="posture-segment" />
		<Input
			data-testid="posture-search"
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

{#if overfull}
	<p
		role="alert"
		data-testid="posture-overfull"
		class="mb-3 rounded-lg border border-line bg-panel-muted px-3 py-2 text-sm text-ink"
	>
		{m.admin_posture_full({ max: MAX_PUBLIC_POSTURE_STATEMENTS })}
	</p>
{/if}

<OrderedTable
	expectedField="expectedOrder"
	{sections}
	columns={[
		{ key: 'label', header: m.admin_posture_label(), cell: labelCell },
		{ key: 'status', header: m.admin_posture_status(), cell: statusCell, hideBelow: 'md' },
		{ key: 'link', header: m.admin_posture_link(), cell: linkCell, hideBelow: 'lg' },
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
	name={nameOf}
	action="?/reorder"
	testIdPrefix="posture"
	{linked}
	{empty}
	{refused}
	{filterActive}
	{query}
/>
