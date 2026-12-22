<script lang="ts">
	import { segmentLinks } from '#lib/admin-types.ts';
	import { agreementState } from '#lib/admin/agreements.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { languageList, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'name', header: m.admin_agreement_name() },
		{ key: 'version', header: m.admin_agreement_version_column(), hideBelow: 'md' as const },
		{ key: 'status', header: m.admin_status() }
	]);

	const SEGMENT_LABEL = {
		all: m.admin_filter_all,
		'in-force': m.admin_agreement_filter_in_force,
		none: m.admin_agreement_filter_none
	};

	let segments = $derived(
		segmentLinks(SEGMENT_LABEL, localizePath('/admin/agreements', data.locale))
	);

	let rows = $derived(
		data.templates.filter((row) =>
			data.segment === 'in-force'
				? row.effectiveVersionNumber !== null
				: data.segment === 'none'
					? row.effectiveVersionNumber === null
					: true
		)
	);
</script>

{#snippet emptyState()}
	<EmptyState
		data-testid="agreements-empty"
		title={m.admin_agreements_empty_title()}
		message={m.admin_agreements_empty_message()}
	>
		<Button
			variant="secondary"
			href={localizePath('/admin/agreements/new', data.locale)}
			data-testid="agreements-empty-create"
		>
			{m.admin_agreements_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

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
	{rows}
	{columns}
	testIdPrefix="agreement"
	segments={data.templates.length > 0 ? segments : null}
	activeSegment={data.segment}
	empty={data.templates.length === 0 ? emptyState : null}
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
		{:else if key === 'version'}
			{#if row.effectiveVersionNumber !== null}
				{m.admin_agreement_version_heading({ version: row.effectiveVersionNumber })}
			{:else if row.blockedLocales.length > 0}
				<span class="text-ink-muted">
					{m.admin_agreement_list_blocked({
						languages: languageList(row.blockedLocales, data.locale)
					})}
				</span>
			{:else}
				<span class="text-ink-muted">{m.admin_agreement_list_none()}</span>
			{/if}
		{:else if key === 'status'}
			{@const state = agreementState(row.effectiveVersionNumber, row.everPublished)}
			<ContentStateBadge
				{state}
				label={state === 'hidden' ? m.admin_agreement_state_not_in_force() : null}
			/>
		{/if}
	{/snippet}
</DataTable>
