<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<PageHeader title={m.admin_new()} />

<form
	method="POST"
	use:enhance={guardSubmit}
	class="grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4"
>
	<Field label={m.admin_slug()}>
		<Input data-testid="update-slug" name="slug" required />
	</Field>

	<Field label={m.admin_kind()}>
		<Select data-testid="update-kind" name="kind">
			{#each UPDATE_KINDS as kind (kind)}
				<option value={kind}>{updateKindLabel(kind)}</option>
			{/each}
		</Select>
	</Field>

	{#if form?.field === 'slug'}
		<p data-testid="error-slug" class="text-sm text-danger">{m.admin_error_slug()}</p>
	{/if}

	<Button variant="primary" data-testid="update-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
