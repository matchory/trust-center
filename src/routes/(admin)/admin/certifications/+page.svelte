<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'framework', header: m.admin_framework() },
		{ key: 'issuer', header: m.admin_issuer() },
		{ key: 'published', header: m.admin_published() }
	]);
</script>

<PageHeader title={m.nav_certifications()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/certifications/new', data.locale)}
			data-testid="certifications-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.certifications}
	{columns}
	testIdPrefix="certifications"
	searchText={(item) => [item.slug, item.framework, item.issuer ?? ''].join(' ')}
>
	{#snippet cell(item, key)}
		{#if key === 'framework'}
			<a
				href={localizePath(`/admin/certifications/${item.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{item.framework}
			</a>
		{:else if key === 'issuer'}{item.issuer ?? '—'}
		{:else if key === 'published'}{item.published ? '✓' : '—'}{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="certifications-empty"
			title={m.admin_certifications_empty_title()}
			message={m.admin_certifications_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/certifications/new', data.locale)}
				data-testid="certifications-empty-create"
			>
				{m.admin_certifications_empty_action()}
			</Button>
		</EmptyState>
	{/snippet}
</DataTable>
