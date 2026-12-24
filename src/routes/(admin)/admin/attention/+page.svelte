<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import ValidityBadge from '#lib/components/admin/ValidityBadge.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { EXPIRING_SOON_DAYS, formatDay } from '#lib/format.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = PageData['items'][number];

	const nameFor = (row: Row) => nameOf(row.names, data.locale, data.defaultLocale) ?? row.slug;

	const kindOf = (row: Row) =>
		row.file
			? m.admin_attention_document({ language: languageName(row.file.locale, data.locale) })
			: m.admin_attention_certification();

	const columns = $derived([
		{ key: 'name', header: m.admin_name(), sortValue: nameFor },
		{ key: 'validUntil', header: m.admin_valid_until(), sortValue: byEnd },
		{
			key: 'owner',
			header: m.admin_owner(),
			sortValue: (row: Row) => row.owner?.name ?? ''
		}
	]);

	function byEnd(row: Row) {
		return row.validUntil.getTime();
	}
</script>

<PageHeader title={m.admin_attention()} />

<section class="mt-6" data-testid="attention-expiring">
	<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_expiring_title()}</h2>
	<p class="mb-3 text-sm text-ink-muted">
		{m.admin_attention_expiring_hint({ days: EXPIRING_SOON_DAYS })}
	</p>
	{#if data.items.length === 0}
		<Panel>
			<EmptyState
				data-testid="attention-expiring-empty"
				title={m.admin_attention_expiring_empty_title()}
				message={m.admin_attention_expiring_empty({ days: EXPIRING_SOON_DAYS })}
			/>
		</Panel>
	{:else}
		<DataTable
			rows={data.items}
			{columns}
			testIdPrefix="attention-expiring"
			searchText={(row) => [nameFor(row), row.slug, row.owner?.name ?? ''].join(' ')}
		>
			{#snippet cell(row, key)}
				{#if key === 'name'}
					<a
						href={localizePath(row.path, data.locale)}
						class="font-medium underline underline-offset-4"
					>
						{nameFor(row)}
					</a>
					<span class="block text-sm text-ink-muted">{kindOf(row)}</span>
				{:else if key === 'validUntil'}
					<span class="flex flex-wrap items-center gap-2">
						<span class="tabular">{formatDay(row.validUntil, data.locale)}</span>
						<ValidityBadge validity={row.validity} />
					</span>
				{:else if key === 'owner'}
					{row.owner?.name ?? m.admin_no_owner()}
				{/if}
			{/snippet}
		</DataTable>
	{/if}
</section>
