<script lang="ts">
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { CONTROL_STATUS_TONE, controlStatusLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const groupName = (id: string) => data.groups.find((group) => group.id === id)?.slug ?? '';

	let columns = $derived([
		{ key: 'title', header: m.admin_title() },
		{ key: 'group', header: m.admin_group() },
		{ key: 'published', header: m.admin_published() },
		{ key: 'status', header: m.admin_status() }
	]);
</script>

<PageHeader title={m.nav_controls()}>
	{#snippet actions()}
		<Button href={localizePath('/admin/controls/groups', data.locale)}>
			{m.admin_groups()}
		</Button>
		<Button
			variant="primary"
			href={localizePath('/admin/controls/new', data.locale)}
			data-testid="controls-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.controls}
	{columns}
	testIdPrefix="controls"
	searchText={(item) => [item.slug, ...Object.values(item.titles)].join(' ')}
>
	{#snippet cell(item, key)}
		{#if key === 'title'}
			<a
				href={localizePath(`/admin/controls/${item.id}`, data.locale)}
				class="font-medium underline underline-offset-4"
			>
				{item.titles[data.locale] ?? item.titles[data.defaultLocale] ?? item.slug}
			</a>
			<span class="ml-2 font-mono text-sm text-ink-muted">{item.slug}</span>
		{:else if key === 'group'}{groupName(item.groupId)}
		{:else if key === 'published'}{item.published ? '✓' : '—'}
		{:else if key === 'status'}
			<Badge tone={CONTROL_STATUS_TONE[item.status]}>{controlStatusLabel(item.status)}</Badge>
		{/if}
	{/snippet}
</DataTable>
