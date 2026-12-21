<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { MAX_PUBLIC_POSTURE_STATEMENTS } from '#lib/content-types.ts';
	import { postureLinkSummary, postureStatusLabel } from '#lib/admin/posture.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'label', header: m.admin_posture_label() },
		{ key: 'status', header: m.admin_posture_status() },
		{ key: 'link', header: m.admin_posture_link() },
		{ key: 'published', header: m.admin_published() },
		{ key: 'position', header: m.admin_posture_position() }
	]);

	let publishedCount = $derived(data.statements.filter((item) => item.published).length);

	/** The default locale's label, falling back to whatever exists, then to the slug. */
	const labelOf = (item: (typeof data.statements)[number]) =>
		(
			item.translations.find((translation) => translation.locale === data.defaultLocale) ??
			item.translations[0]
		)?.label;
</script>

<PageHeader title={m.nav_posture()} description={m.admin_posture_intro()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/posture/new', data.locale)}
			data-testid="posture-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

{#if publishedCount > MAX_PUBLIC_POSTURE_STATEMENTS}
	<Notice
		tone="warn"
		title={m.admin_posture_over_limit_title()}
		class="mb-4"
		data-testid="posture-over-limit"
	>
		{m.admin_posture_over_limit({ count: publishedCount })}
	</Notice>
{/if}

<DataTable
	rows={data.statements}
	{columns}
	testIdPrefix="posture"
	searchText={(item) =>
		[item.slug, ...item.translations.map((translation) => translation.label)].join(' ')}
>
	{#snippet cell(item, key)}
		{#if key === 'label'}
			<a
				href={localizePath(`/admin/posture/${item.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{labelOf(item) ?? m.admin_posture_no_label()}
			</a>
		{:else if key === 'status'}{postureStatusLabel(item.status)}
		{:else if key === 'link'}{postureLinkSummary(item, data.documentTitles, data.locale)}
		{:else if key === 'published'}{item.published ? '✓' : '—'}
		{:else if key === 'position'}{item.position}{/if}
	{/snippet}
	{#snippet empty()}
		<EmptyState
			data-testid="posture-empty"
			title={m.admin_posture_empty_title()}
			message={m.admin_posture_empty_message()}
		>
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button
				variant="secondary"
				href={localizePath('/admin/posture/new', data.locale)}
				data-testid="posture-empty-create"
			>
				{m.admin_posture_empty_action()}
			</Button>
		</EmptyState>
	{/snippet}
</DataTable>
