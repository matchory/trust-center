<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import { documentShownIn, documentState } from '#lib/admin/documents.ts';
	import { DOCUMENT_SEGMENTS } from '#lib/admin-types.ts';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['pinned'][number];

	const SEGMENT_LABEL = {
		all: m.admin_filter_all,
		published: m.admin_content_state_published,
		draft: m.admin_content_state_draft,
		archived: m.admin_document_status_archived
	};

	// Links, as every pill group in the console is (`SegmentedFilter` says why);
	// the load only reads which one is active, and the rows are filtered here.
	let segments = $derived(
		DOCUMENT_SEGMENTS.map((value) => ({
			value,
			label: SEGMENT_LABEL[value](),
			href:
				localizePath('/admin/documents', data.locale) + (value === 'all' ? '' : `?segment=${value}`)
		}))
	);

	let query = $state('');

	const title = (row: Row) => row.title ?? m.admin_documents_no_title();

	const matches = (row: Row) => {
		if (data.segment !== 'all' && row.status !== data.segment) return false;
		return [row.title ?? '', row.slug].join(' ').toLowerCase().includes(query.trim().toLowerCase());
	};

	const categoryOf = (row: Row) =>
		data.categories.find((category) => category.id === row.categoryId);

	const shownIn = (row: Row) =>
		documentShownIn(
			row.titleLocales,
			categoryOf(row)?.nameLocales ?? [],
			data.locales,
			data.defaultLocale
		);

	const stateOf = (row: Row) => documentState(row.status, shownIn(row));

	let total = $derived(
		data.categories.reduce((sum, category) => sum + category.documents.length, 0)
	);

	let filtered = $derived(
		data.categories.map((category) => ({
			id: category.id,
			title: category.name,
			rows: category.documents.filter(matches)
		}))
	);
	let shown = $derived(filtered.reduce((sum, section) => sum + section.rows.length, 0));

	// A category's order is only submitted whole, so moves are off whenever a
	// filter hides any row; and while one does, a category with nothing left to
	// show is left out rather than drawn as a bare heading.
	let filterActive = $derived(shown < total);
	let sections = $derived(
		filterActive ? filtered.filter((section) => section.rows.length > 0) : filtered
	);

	// The pins as a move put them on screen, until the server's answer has
	// been applied (as `OrderedTable` keeps a moved order). The pinned section
	// is never filtered: it holds five at most, and is posted whole.
	let pendingPins = $state<string[] | null>(null);
	let pinIds = $derived(pendingPins ?? data.pinned.map((row) => row.id));
	let pinnedRows = $derived.by(() => {
		const byId = new Map(
			data.categories.flatMap((category) => category.documents).map((row) => [row.id, row])
		);
		return pinIds.flatMap((id) => byId.get(id) ?? []);
	});
	let full = $derived(pinIds.length >= data.homeMax);

	let pinForm = $state<HTMLFormElement>();
	let announcement = $state('');

	/** Pins or unpins by posting the whole list, which is what `documents.pin` takes. */
	async function submitPins(next: string[], message: string) {
		if (submitGuard.busy) return;
		pendingPins = next;
		announcement = message;
		await tick();
		pinForm?.requestSubmit();
	}

	const rowById = (id: string) =>
		data.categories.flatMap((category) => category.documents).find((row) => row.id === id);

	function pin(id: string, beforeId: string | null = null) {
		const row = rowById(id);
		if (!row || pinIds.includes(id) || full) return;
		const next = [...pinIds];
		next.splice(beforeId === null ? next.length : next.indexOf(beforeId), 0, id);
		return submitPins(next, m.admin_documents_pinned({ name: title(row) }));
	}

	function unpin(id: string) {
		const row = rowById(id);
		if (!row) return;
		return submitPins(
			pinIds.filter((other) => other !== id),
			m.admin_documents_unpinned({ name: title(row) })
		);
	}

	const closeMenu = (event: MouseEvent) =>
		(event.currentTarget as HTMLElement).closest<HTMLElement>('[popover]')?.hidePopover();

	const pinSubmit = guarded(() => async ({ result, update }) => {
		if (result.type !== 'success') announcement = '';
		try {
			await update();
		} finally {
			pendingPins = null;
		}
	});

	let refusedOrder = $derived(form?.field === 'ids' && form?.message === 'precondition');
	// Refused as stale: a document named that no longer exists, or the pins
	// changed since the page loaded (`expectedOrder`). Either way the server's
	// pins are what the page now shows.
	let refusedPins = $derived(
		(form?.field === 'pinned' && form?.message === 'precondition') ||
			form?.field === 'expectedOrder'
	);
	// A refused action reloads nothing by itself, and the pins on screen are
	// the stale ones that were refused: read them again, so the page shows the
	// pins as they stand while the refusal says why.
	$effect(() => {
		if (refusedPins) void invalidateAll();
	});
	// What the page loaded, posted with every pin list so a stale tab is refused.
	let expectedPins = $derived(data.pinned.map((row) => ({ name: 'expectedOrder', value: row.id })));
	// A list sent past five: the page refuses that before posting it, so this
	// is the operation's own count (its bound on `pinned`), in the same words.
	let overfull = $derived(form?.field === 'pinned' && form?.message === 'too-many');

	const fullText = () => m.admin_documents_full({ max: data.homeMax });

	/** On a pinned row that takes no place on the home page: why. */
	function placeNote(row: Row): string | null {
		if (row.status !== 'published') return m.admin_document_home_unpublished();
		if (shownIn(row).length === 0) return m.admin_document_home_not_shown();
		return null;
	}
</script>

{#snippet titleCell(row: Row)}
	<span class="grid gap-0.5">
		<a
			href={localizePath(`/admin/documents/${row.id}`, data.locale)}
			class="font-medium underline underline-offset-4"
		>
			{title(row)}
		</a>
		{#if row.pinPosition !== null}
			<span class="text-sm text-ink-muted" data-testid="document-pinned-marker-{row.id}">
				{m.admin_documents_pinned_marker()}
			</span>
		{/if}
	</span>
{/snippet}

{#snippet pinnedTitleCell(row: Row)}
	{@const note = placeNote(row)}
	<span class="grid gap-0.5">
		<a
			href={localizePath(`/admin/documents/${row.id}`, data.locale)}
			class="font-medium underline underline-offset-4"
		>
			{title(row)}
		</a>
		{#if note}
			<span class="text-sm text-warn" data-testid="document-pinned-note-{row.id}">{note}</span>
		{/if}
	</span>
{/snippet}

{#snippet categoryCell(row: Row)}
	{categoryOf(row)?.name ?? ''}
{/snippet}

{#snippet tierCell(row: Row)}
	{tierLabel(row.tier, 'list')}
{/snippet}

{#snippet stateCell(row: Row)}
	<ContentStateBadge state={stateOf(row)} />
{/snippet}

<!-- The pin action of a category row: pin, or unpin a pinned one. Full, the
     pin is off and says why where it is offered. -->
{#snippet categoryMenu(row: Row)}
	{#if row.pinPosition !== null || pinIds.includes(row.id)}
		<button
			type="button"
			data-testid="unpin"
			class="flex w-full cursor-pointer items-center"
			onclick={(event) => {
				closeMenu(event);
				unpin(row.id);
			}}
		>
			{m.admin_documents_unpin()}
		</button>
	{:else}
		<button
			type="button"
			data-testid="pin"
			disabled={full}
			class="grid w-full cursor-pointer gap-0.5 text-left disabled:cursor-not-allowed"
			onclick={(event) => {
				closeMenu(event);
				pin(row.id);
			}}
		>
			<span class={full ? 'opacity-40' : ''}>{m.admin_documents_pin()}</span>
			{#if full}
				<span data-testid="pin-full" class="max-w-64 text-xs text-ink-muted">{fullText()}</span>
			{/if}
		</button>
	{/if}
{/snippet}

{#snippet pinnedMenu(row: Row)}
	<button
		type="button"
		data-testid="unpin"
		class="flex w-full cursor-pointer items-center"
		onclick={(event) => {
			closeMenu(event);
			unpin(row.id);
		}}
	>
		{m.admin_documents_unpin()}
	</button>
{/snippet}

{#snippet empty()}
	{#if data.categories.length === 0}
		<!-- Every document is created in a category: with none, the first
		     action is to make one, not a create form that cannot be sent. -->
		<EmptyState
			data-testid="documents-no-category"
			title={m.admin_documents_no_category_title()}
			message={m.admin_documents_no_category_message()}
		>
			<Button
				variant="secondary"
				href={localizePath('/admin/documents/categories', data.locale)}
				data-testid="documents-no-category-action"
			>
				{m.admin_documents_no_category_action()}
			</Button>
		</EmptyState>
	{:else}
		<EmptyState
			data-testid="documents-empty"
			title={m.admin_documents_empty_title()}
			message={m.admin_documents_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/documents/new', data.locale)}
				data-testid="documents-empty-create"
			>
				{m.admin_documents_empty_action()}
			</Button>
		</EmptyState>
	{/if}
{/snippet}

<!-- The intro names the home page's places, so it waits for a list that has
     documents; the empty state says what documents are for. -->
<PageHeader
	title={m.nav_documents()}
	description={total > 0 ? m.admin_documents_intro({ max: data.homeMax }) : null}
>
	{#snippet actions()}
		<Button href={localizePath('/admin/documents/categories', data.locale)}>
			{m.admin_categories()}
		</Button>
		<Button
			variant="primary"
			href={localizePath('/admin/documents/new', data.locale)}
			data-testid="documents-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

{#if total > 0}
	{#if overfull}
		<p
			role="alert"
			data-testid="documents-pinned-overfull"
			class="mb-3 rounded-lg border border-line bg-panel-muted px-3 py-2 text-sm text-ink"
		>
			{fullText()}
		</p>
	{/if}

	<section class="mb-8" data-testid="documents-pinned">
		<OrderedTable
			sections={[
				{
					id: 'pinned',
					title: m.admin_documents_section_pinned({ count: pinIds.length, max: data.homeMax }),
					name: m.admin_documents_section_pinned_name(),
					rows: pinnedRows
				}
			]}
			columns={[
				{ key: 'title', header: m.admin_title(), cell: pinnedTitleCell },
				{ key: 'category', header: m.admin_category(), cell: categoryCell, hideBelow: 'md' },
				{ key: 'state', header: m.admin_status(), cell: stateCell }
			]}
			name={title}
			action="?/pin"
			testIdPrefix="document-pinned"
			{empty}
			refused={refusedPins}
			hidden={expectedPins}
			menu={pinnedMenu}
			dragGroup="documents"
			foreign={{
				accepts: (id) => (pinIds.includes(id) ? 'no' : full ? 'full' : 'yes'),
				full: fullText,
				drop: (id, _section, beforeId) => pin(id, beforeId),
				empty: () => m.admin_documents_pinned_empty()
			}}
		/>
	</section>

	<div class="flex flex-wrap items-center gap-3 pb-3">
		<SegmentedFilter {segments} active={data.segment} testIdPrefix="documents-segment" />
		<Input
			data-testid="documents-search"
			value={query}
			oninput={(event) => (query = event.currentTarget.value)}
			placeholder={m.admin_search()}
			class="w-64"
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
		{ key: 'title', header: m.admin_title(), cell: titleCell },
		{ key: 'tier', header: m.admin_tier(), cell: tierCell, hideBelow: 'md' },
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
	name={title}
	action="?/reorder"
	sectionField="categoryId"
	testIdPrefix="document"
	{empty}
	refused={refusedOrder}
	{filterActive}
	{query}
	menu={categoryMenu}
	dragGroup="documents"
	foreign={{
		// A pinned row dragged onto the categories is taken off the home page.
		accepts: () => 'yes',
		full: fullText,
		drop: (id) => unpin(id)
	}}
/>

<!-- A live region for pins and unpins, whichever way they were made. -->
<p aria-live="polite" class="sr-only">{announcement}</p>

<!-- The pinned list, posted whole by a pin or unpin from a menu or a drag
     between the two tables; moves among the pins post the pinned table's own
     form. Enhanced, so the page's data reloads after. -->
<form method="POST" action="?/pin" use:enhance={pinSubmit} bind:this={pinForm} class="hidden">
	{#each pinIds as id (id)}
		<input type="hidden" name="id" value={id} />
	{/each}
	{#each data.pinned as row (row.id)}
		<input type="hidden" name="expectedOrder" value={row.id} />
	{/each}
</form>
