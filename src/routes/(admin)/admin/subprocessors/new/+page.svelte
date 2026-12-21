<script lang="ts">
	import { slugError } from '#lib/admin/form-failures.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<PageHeader title={m.admin_new_subprocessor_title()} />

<form
	method="POST"
	use:enhance={guardSubmit}
	class="grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4"
>
	<Field
		label={m.admin_name()}
		error={form?.field === 'name'
			? m.admin_error_required()
			: slugError(form, m.admin_error_slug_from_name())}
	>
		<Input data-testid="subprocessor-name" name="name" required />
	</Field>

	<Field label={m.admin_legal_entity()}>
		<Input
			data-testid="subprocessor-legal-entity"
			name="legalEntity"
			required
			placeholder={m.admin_placeholder_legal_entity()}
		/>
	</Field>

	<Field label={m.subprocessors_country()}>
		<Input
			data-testid="subprocessor-country"
			name="country"
			required
			maxlength={2}
			placeholder={m.admin_placeholder_country()}
		/>
	</Field>

	<Field label={m.subprocessors_region()}>
		<Input
			data-testid="subprocessor-region"
			name="region"
			required
			placeholder={m.admin_placeholder_region()}
		/>
	</Field>

	<Button variant="primary" data-testid="subprocessor-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
