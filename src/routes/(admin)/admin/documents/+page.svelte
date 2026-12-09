<script lang="ts">
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { documentStatusLabel } from '#lib/admin/words.ts';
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

	const STATUS_TONE: Record<string, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		draft: 'warn',
		published: 'ok',
		archived: 'neutral'
	};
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
				{doc.titles[data.locale] ?? doc.titles[data.defaultLocale] ?? doc.slug}
			</a>
			<span class="ml-2 font-mono text-sm text-ink-muted">{doc.slug}</span>
		{:else if key === 'category'}{categoryName(doc.categoryId)}
		{:else if key === 'tier'}{tierLabel(doc.tier, 'list')}
		{:else if key === 'status'}
			<Badge tone={STATUS_TONE[doc.status] ?? 'neutral'}>{documentStatusLabel(doc.status)}</Badge>
		{/if}
	{/snippet}
</DataTable>
