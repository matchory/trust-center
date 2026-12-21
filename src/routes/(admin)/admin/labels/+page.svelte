<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let listHref = $derived(localizePath('/admin/labels', data.locale));
	// A refused create keeps its form open: the answer may come back at the
	// action's own address (without JavaScript), which has no `?new`.
	let creating = $derived(data.creating || form?.field === 'key');

	let columns = $derived([
		{ key: 'key', header: m.admin_label_key() },
		{ key: 'description', header: m.admin_label_description() },
		{ key: 'created', header: m.admin_token_created() },
		{ key: 'delete', header: '' }
	]);

	// `id` here is the table's row identity, not the record's: DataTable keys and
	// test-ids each row by `id`, and task 12's e2e spec drives rows by
	// `label-row-<key>`, not the label's own uuid. So `id` carries the key, and
	// the uuid the delete action actually needs travels alongside as `recordId`.
	let rows = $derived(
		data.labels.map((label) => ({
			id: label.key,
			recordId: label.id,
			key: label.key,
			description: label.description,
			createdAt: label.createdAt
		}))
	);
</script>

<PageHeader title={m.nav_labels()} description={m.admin_labels_intro()}>
	{#snippet actions()}
		{#if !creating}
			<Button variant="primary" href="{listHref}?new" data-testid="label-new">
				{m.admin_new()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if creating}
	<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid max-w-lg gap-3">
		<Panel title={m.admin_label_new()}>
			<div class="grid gap-3">
				<Field label={m.admin_label_key()} hint={m.admin_label_key_hint()}>
					<Input
						data-testid="label-key"
						name="key"
						required
						placeholder={m.admin_placeholder_label_key()}
						class="font-mono"
						invalid={form?.field === 'key'}
					/>
				</Field>

				<Field label={m.admin_label_description()}>
					<Input data-testid="label-description" name="description" />
				</Field>

				{#if form?.field === 'key'}
					<p data-testid="error-key" class="text-sm text-danger">{m.admin_label_key_hint()}</p>
				{/if}

				<div class="flex flex-wrap items-center gap-2">
					<Button variant="primary" data-testid="label-create">{m.admin_create()}</Button>
					<Button variant="ghost" href={listHref} data-testid="label-cancel">
						{m.admin_cancel()}
					</Button>
				</div>
			</div>
		</Panel>
	</form>
{/if}

{#if form?.message === 'in_use'}
	<p data-testid="label-in-use" class="mb-2 text-sm text-danger">{m.admin_label_in_use()}</p>
{/if}

{#if data.labels.length === 0}
	<EmptyState
		data-testid="labels-empty"
		title={m.admin_labels_empty_title()}
		message={m.admin_labels_empty_message()}
	>
		{#if !creating}
			<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
			<Button variant="secondary" href="{listHref}?new" data-testid="labels-empty-create">
				{m.admin_label_new()}
			</Button>
		{/if}
	</EmptyState>
{:else}
	<DataTable
		{rows}
		{columns}
		testIdPrefix="label-row"
		searchText={(row) => [row.key, row.description ?? ''].join(' ')}
	>
		{#snippet cell(row, key)}
			{#if key === 'key'}
				<span class="font-mono text-sm">{row.key}</span>
			{:else if key === 'description'}
				{row.description ?? '—'}
			{:else if key === 'created'}
				{formatDay(row.createdAt, data.locale)}
			{:else if key === 'delete'}
				<form method="POST" action="?/delete" use:enhance={guardSubmit}>
					<input type="hidden" name="id" value={row.recordId} />
					<Button size="sm" data-testid="label-delete-{row.key}">
						{m.admin_delete()}
					</Button>
				</form>
			{/if}
		{/snippet}
	</DataTable>
{/if}
