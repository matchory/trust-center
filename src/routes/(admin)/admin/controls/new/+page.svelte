<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { CONTROL_STATUSES } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_new()} />

<form
	method="POST"
	use:enhance={guardSubmit}
	class="grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4"
>
	<Field label={m.admin_slug()}>
		<Input data-testid="control-slug" name="slug" required />
	</Field>

	<!-- The one way this field fails: the group was deleted after the page
	     loaded, and the operation names the field (`foreignKeyFields`). -->
	<Field
		label={m.admin_group()}
		error={form?.field === 'groupId' ? m.admin_error_missing_group() : null}
	>
		<Select data-testid="control-group" name="groupId" required>
			{#each data.groups as group (group.id)}
				<option value={group.id}>{group.names[data.locale] ?? group.slug}</option>
			{/each}
		</Select>
	</Field>

	<Field label={m.admin_status()}>
		<Select data-testid="control-status" name="status">
			{#each CONTROL_STATUSES as status (status)}
				<option value={status}>{status}</option>
			{/each}
		</Select>
	</Field>

	{#if form?.field === 'slug'}
		<p data-testid="error-slug" class="text-sm text-danger">{m.admin_error_slug()}</p>
	{/if}

	<Button variant="primary" data-testid="control-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
