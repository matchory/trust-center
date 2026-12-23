<script lang="ts">
	import { enhance } from '$app/forms';
	import { tick } from 'svelte';
	import { documentShownIn, documentState } from '#lib/admin/documents.ts';
	import { DOCUMENT_SEGMENT_LABEL, segmentLinks } from '#lib/admin-types.ts';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import ListToolbar from '#lib/components/admin/ListToolbar.svelte';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['pinned'][number];

	let segments = $derived(
		segmentLinks(DOCUMENT_SEGMENT_LABEL, localizePath('/admin/documents', data.locale))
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

	let filterActive = $derived(shown < total);
	let sections = $derived(
		filterActive ? filtered.filter((section) => section.rows.length > 0) : filtered
	);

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
	let categoryTable = $state<OrderedTable<Row>>();
	let pinnedSection = $state<HTMLElement>();

	// The reload drops the focus, and unpinning removes the row it may have been in.
	let refocus = () => {};

	async function submitPins(id: string, next: string[], message: string) {
		if (submitGuard.busy) return;
		const from = document.activeElement;
		refocus = () => {
			if (!(from instanceof HTMLElement) || from === document.body) return;
			if (from.isConnected) from.focus();
			else if (!categoryTable?.focusRow(id)) pinnedSection?.focus();
		};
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
		return submitPins(id, next, m.admin_documents_pinned({ name: title(row) }));
	}

	function unpin(id: string) {
		const row = rowById(id);
		if (!row) return;
		return submitPins(
			id,
			pinIds.filter((other) => other !== id),
			m.admin_documents_unpinned({ name: title(row) })
		);
	}

	const closeMenu = (event: MouseEvent) =>
		(event.currentTarget as HTMLElement).closest<HTMLElement>('[popover]')?.hidePopover();

	const pinSubmit = guarded(() => async ({ result, update }) => {
		if (result.type !== 'success') announcement = '';
		try {
			// A refusal reloads too: the pins on screen are the stale ones.
			await update({ refreshAll: true, navigate: false });
		} finally {
			pendingPins = null;
			await tick();
			refocus();
		}
	});

	let refusedOrder = $derived(
		form?.field === 'ids' &&
			(form.message !== 'too-many' || m.admin_reorder_too_many({ max: data.orderMax }))
	);
	let refusedPins = $derived(form?.field === 'pinned');

	const fullText = () => m.admin_documents_full({ max: data.homeMax });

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

{#snippet categoryMenu(row: Row)}
	{#if row.pinPosition !== null || pinIds.includes(row.id)}
		{@render unpinItem(row)}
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

{#snippet unpinItem(row: Row)}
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
	<section
		bind:this={pinnedSection}
		tabindex="-1"
		aria-label={m.admin_documents_section_pinned_name()}
		class="mb-8"
		data-testid="documents-pinned"
	>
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
			expectedField="expectedOrder"
			testIdPrefix="document-pinned"
			{empty}
			refused={refusedPins}
			menu={unpinItem}
			dragGroup="documents"
			foreign={{
				accepts: (id) => (pinIds.includes(id) ? 'no' : full ? 'full' : 'yes'),
				full: fullText,
				drop: (id, _section, beforeId) => pin(id, beforeId),
				empty: () => m.admin_documents_pinned_empty()
			}}
		/>
	</section>

	<ListToolbar
		{segments}
		active={data.segment}
		bind:query
		count={shown}
		{total}
		testIdPrefix="documents"
	/>
{/if}

<OrderedTable
	bind:this={categoryTable}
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
		accepts: () => 'yes',
		full: fullText,
		drop: (id) => unpin(id)
	}}
/>

<p aria-live="polite" class="sr-only">{announcement}</p>

<form method="POST" action="?/pin" use:enhance={pinSubmit} bind:this={pinForm} class="hidden">
	{#each pinIds as id (id)}
		<input type="hidden" name="id" value={id} />
	{/each}
	{#each data.pinned as row (row.id)}
		<input type="hidden" name="expectedOrder" value={row.id} />
	{/each}
</form>
