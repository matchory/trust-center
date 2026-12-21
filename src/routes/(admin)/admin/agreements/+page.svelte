<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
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
		{ key: 'name', header: m.admin_agreement_name() },
		{ key: 'status', header: m.admin_agreement_status() }
	]);
</script>

<PageHeader title={m.nav_agreements()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/agreements/new', data.locale)}
			data-testid="agreement-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.templates}
	{columns}
	testIdPrefix="agreement"
	searchText={(row) => [row.slug, ...Object.values(row.names)].join(' ')}
>
	{#snippet cell(row, key)}
		{#if key === 'name'}
			<a
				href={localizePath(`/admin/agreements/${row.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{nameOf(row.names, data.locale, data.defaultLocale) ?? row.slug}
			</a>
		{:else if key === 'status'}
			{#if row.effectiveVersionNumber !== null}
				<Badge tone="ok">
					{m.admin_agreement_effective({ version: row.effectiveVersionNumber })}
				</Badge>
			{:else}
				<Badge tone="warn">{m.admin_agreement_no_effective_version()}</Badge>
				{#if row.blockedLocales.length > 0}
					<span class="ml-1 text-ink-muted">
						({m.admin_agreement_blocked_locales({ locales: row.blockedLocales.join(', ') })})
					</span>
				{/if}
			{/if}
		{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="agreements-empty"
			title={m.admin_agreements_empty_title()}
			message={m.admin_agreements_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/agreements/new', data.locale)}
				data-testid="agreements-empty-create"
			>
				{m.admin_agreements_empty_action()}
			</Button>
		</EmptyState>
	{/snippet}
</DataTable>
