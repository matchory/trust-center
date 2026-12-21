<script lang="ts">
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'name', header: m.admin_name() },
		{ key: 'country', header: m.subprocessors_country() },
		{ key: 'published', header: m.admin_published() },
		{ key: 'coverage', header: m.subprocessors_notice_column() }
	]);
</script>

<PageHeader title={m.nav_subprocessors()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/subprocessors/new', data.locale)}
			data-testid="subprocessors-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.subprocessors}
	{columns}
	testIdPrefix="subprocessors"
	searchText={(item) => [item.slug, item.name, item.legalEntity].join(' ')}
>
	{#snippet cell(item, key)}
		{#if key === 'name'}
			<a
				href={localizePath(`/admin/subprocessors/${item.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{item.name}
			</a>
		{:else if key === 'country'}{item.country}
		{:else if key === 'published'}{item.published ? '✓' : '—'}
		{:else if key === 'coverage'}
			{#if item.coverage}
				<!-- Advisory only: it does not block publishing a subprocessor,
				     because the system does not know the contract and must not
				     pretend to (spec §7, P4.9). -->
				<Badge tone="warn" data-testid="subprocessor-notice-{item.slug}">
					{item.coverage === 'removal-unannounced'
						? m.subprocessors_notice_removal()
						: m.subprocessors_notice_addition()}
				</Badge>
			{:else}—{/if}
		{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="subprocessors-empty"
			title={m.admin_subprocessors_empty_title()}
			message={m.admin_subprocessors_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/subprocessors/new', data.locale)}
				data-testid="subprocessors-empty-create"
			>
				{m.admin_subprocessors_empty_action()}
			</Button>
		</EmptyState>
	{/snippet}
</DataTable>
