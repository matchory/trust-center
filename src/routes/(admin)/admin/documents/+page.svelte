<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { DOCUMENT_STATUS_TONE, documentStatusLabel } from '#lib/admin/words.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const categoryName = (id: string) =>
		data.categories.find((category) => category.id === id)?.slug ?? '';

	let columns = $derived([
		{ key: 'title', header: m.admin_title() },
		{ key: 'category', header: m.admin_category() },
		{ key: 'tier', header: m.admin_tier() },
		{ key: 'status', header: m.admin_status() }
	]);
</script>

<PageHeader title={m.nav_documents()}>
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

<DataTable
	rows={data.documents}
	{columns}
	testIdPrefix="documents"
	searchText={(doc) => [doc.slug, ...Object.values(doc.titles)].join(' ')}
>
	{#snippet cell(doc, key)}
		{#if key === 'title'}
			<a
				href={localizePath(`/admin/documents/${doc.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug}
			</a>
		{:else if key === 'category'}{categoryName(doc.categoryId)}
		{:else if key === 'tier'}{tierLabel(doc.tier, 'list')}
		{:else if key === 'status'}
			<Badge tone={DOCUMENT_STATUS_TONE[doc.status]}>{documentStatusLabel(doc.status)}</Badge>
		{/if}
	{/snippet}
	{#snippet empty()}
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
	{/snippet}
</DataTable>
