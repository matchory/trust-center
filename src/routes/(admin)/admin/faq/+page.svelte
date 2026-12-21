<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'question', header: m.admin_question() },
		{ key: 'category', header: m.admin_category() },
		{ key: 'published', header: m.admin_published() },
		{ key: 'tier', header: m.admin_tier() }
	]);

	let categoryNames = $derived(
		new Map(
			data.categories.map((category) => [
				category.id,
				nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug
			])
		)
	);
</script>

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

<DataTable
	rows={data.answers}
	{columns}
	testIdPrefix="faq"
	searchText={(item) =>
		[item.slug, categoryNames.get(item.categoryId), ...Object.values(item.questions)].join(' ')}
>
	{#snippet cell(item, key)}
		{#if key === 'question'}
			<a
				href={localizePath(`/admin/faq/${item.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{nameOf(item.questions, data.locale, data.defaultLocale) ?? item.slug}
			</a>
		{:else if key === 'category'}{categoryNames.get(item.categoryId)}
		{:else if key === 'published'}{item.published
				? m.admin_published_yes()
				: m.admin_published_no()}
		{:else if key === 'tier'}{tierLabel(item.tier, 'list')}{/if}
	{/snippet}
	{#snippet empty()}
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
	{/snippet}
</DataTable>
