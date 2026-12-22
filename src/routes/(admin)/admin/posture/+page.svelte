<script lang="ts">
	import { postureLinkSummary, postureStatusLabel } from '#lib/admin/posture.ts';
	import { publishedState } from '#lib/admin/publishing.ts';
	import { CONTENT_SEGMENT_LABEL, matchesContentSegment, segmentLinks } from '#lib/admin-types.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import ListToolbar from '#lib/components/admin/ListToolbar.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { MAX_PUBLIC_POSTURE_STATEMENTS } from '#lib/content-types.ts';
	import { languageList, languageName, localizePath, readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['statements'][number];

	let segments = $derived(
		segmentLinks(CONTENT_SEGMENT_LABEL, localizePath('/admin/posture', data.locale))
	);

	let query = $state('');

	const nameOf = (row: Row) => row.label ?? m.admin_posture_no_label();

	const matches = (row: Row) => {
		const needle = query.trim().toLowerCase();
		if (!matchesContentSegment(row, data.segment)) return false;
		return [row.label ?? '', row.slug].join(' ').toLowerCase().includes(needle);
	};

	let total = $derived(data.statements.length);
	let rows = $derived(data.statements.filter(matches));
	let shownCount = $derived(data.statements.filter((row) => row.published).length);

	let filterActive = $derived(rows.length < total);

	// Published means shown: moving a statement between the sections publishes or withdraws it.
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
	let overfull = $derived(form?.field === 'shown' && form?.message === 'too-many');

	const shownIn = (row: Row) => readableIn(row.textLocales, data.locales, data.defaultLocale);

	function missingNote(row: Row): string | null {
		const missing = data.locales.filter((locale) => !row.textLocales.includes(locale));
		if (missing.length === 0) return null;
		if (!row.published)
			return m.admin_posture_missing({ languages: languageList(missing, data.locale) });
		const skipped = data.locales.filter((locale) => !shownIn(row).includes(locale));
		if (skipped.length > 0) {
			return m.admin_posture_missing_skipped({ languages: languageList(skipped, data.locale) });
		}
		return m.admin_posture_missing_fallback({
			languages: languageList(missing, data.locale),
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
	<ContentStateBadge state={publishedState(row.published, shownIn(row))} />
{/snippet}

{#snippet empty()}
	<EmptyState
		data-testid="posture-empty"
		title={m.admin_posture_empty_title()}
		message={m.admin_posture_empty_message()}
	>
		<Button
			variant="secondary"
			href={localizePath('/admin/posture/new', data.locale)}
			data-testid="posture-empty-create"
		>
			{m.admin_posture_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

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

{#if total > 0}
	<ListToolbar
		{segments}
		active={data.segment}
		bind:query
		count={rows.length}
		{total}
		testIdPrefix="posture"
	/>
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
