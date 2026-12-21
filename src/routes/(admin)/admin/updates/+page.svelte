<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { formatDate } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'title', header: m.admin_title() },
		{ key: 'kind', header: m.admin_kind() },
		{ key: 'publishedAt', header: m.admin_published_at() }
	]);
</script>

<PageHeader title={m.nav_updates()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/updates/new', data.locale)}
			data-testid="updates-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.posts}
	{columns}
	testIdPrefix="updates"
	searchText={(post) => [post.slug, ...Object.values(post.titles)].join(' ')}
>
	{#snippet cell(post, key)}
		{#if key === 'title'}
			<a
				href={localizePath(`/admin/updates/${post.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{nameOf(post.titles, data.locale, data.defaultLocale) ?? post.slug}
			</a>
		{:else if key === 'kind'}{updateKindLabel(post.kind)}
		{:else if key === 'publishedAt'}
			{post.publishedAt ? formatDate(post.publishedAt, data.locale) : '—'}
		{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="updates-empty"
			title={m.admin_updates_empty_title()}
			message={m.admin_updates_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/updates/new', data.locale)}
				data-testid="updates-empty-create"
			>
				{m.admin_updates_empty_action()}
			</Button>
		</EmptyState>
	{/snippet}
</DataTable>
