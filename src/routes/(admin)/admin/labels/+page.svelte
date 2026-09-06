<script lang="ts">
	import { enhance } from '$app/forms';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import FormField from '$lib/components/admin/FormField.svelte';
	import { formatDate } from '$lib/format';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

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

<h1 class="mb-2 text-2xl font-semibold">{m.nav_labels()}</h1>
<p class="mb-6 max-w-2xl text-sm text-neutral-600">{m.admin_labels_intro()}</p>

<form
	method="POST"
	action="?/create"
	use:enhance
	class="mb-8 grid max-w-lg gap-3 rounded border bg-white p-4"
>
	<FormField label={m.admin_label_key()}>
		<input data-testid="label-key" name="key" required class="rounded border px-2 py-1 font-mono" />
		<span class="text-xs text-neutral-500">{m.admin_label_key_hint()}</span>
	</FormField>

	<FormField label={m.admin_label_description()}>
		<input data-testid="label-description" name="description" class="rounded border px-2 py-1" />
	</FormField>

	{#if form?.field === 'key'}
		<p data-testid="error-key" class="text-sm text-red-700">{m.admin_label_key_hint()}</p>
	{/if}

	<button
		data-testid="label-create"
		class="justify-self-start rounded bg-neutral-900 px-3 py-1.5 text-white"
	>
		{m.admin_new()}
	</button>
</form>

{#if form?.message === 'in_use'}
	<p data-testid="label-in-use" class="mb-2 text-sm text-red-700">{m.admin_label_in_use()}</p>
{/if}

{#if data.labels.length === 0}
	<p data-testid="labels-empty" class="rounded border bg-white p-4 text-sm text-neutral-600">
		{m.admin_labels_empty()}
	</p>
{:else}
	<DataTable
		{rows}
		{columns}
		testIdPrefix="label-row"
		searchText={(row) => [row.key, row.description ?? ''].join(' ')}
	>
		{#snippet cell(row, key)}
			{#if key === 'key'}
				<span class="font-mono text-xs">{row.key}</span>
			{:else if key === 'description'}
				{row.description ?? '—'}
			{:else if key === 'created'}
				{formatDate(row.createdAt, data.locale)}
			{:else if key === 'delete'}
				<form method="POST" action="?/delete" use:enhance>
					<input type="hidden" name="id" value={row.recordId} />
					<button data-testid="label-delete-{row.key}" class="rounded border px-2 py-1 text-xs">
						{m.admin_delete()}
					</button>
				</form>
			{/if}
		{/snippet}
	</DataTable>
{/if}
