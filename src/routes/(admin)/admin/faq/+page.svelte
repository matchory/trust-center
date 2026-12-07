<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'question', header: m.admin_question() },
		{ key: 'category', header: m.admin_category() },
		{ key: 'visibility', header: m.admin_visibility() }
	]);
</script>

<PageHeader title={m.nav_faq()}>
	{#snippet actions()}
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
	searchText={(item) => [item.slug, item.category, ...Object.values(item.questions)].join(' ')}
>
	{#snippet cell(item, key)}
		{#if key === 'question'}
			<a
				href={localizePath(`/admin/faq/${item.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{item.questions[data.locale] ?? item.questions[data.defaultLocale] ?? item.slug}
			</a>
			<span class="ml-2 font-mono text-sm text-ink-muted">{item.slug}</span>
		{:else if key === 'category'}{item.category}
		{:else if key === 'visibility'}{item.visibility}{/if}
	{/snippet}
</DataTable>
