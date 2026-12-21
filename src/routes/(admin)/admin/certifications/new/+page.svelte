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

<PageHeader title={m.admin_new_certification_title()} />

<form
	method="POST"
	use:enhance={guardSubmit}
	class="grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4"
>
	<Field
		label={m.admin_framework()}
		error={form?.field === 'framework'
			? m.admin_error_required()
			: slugError(form, m.admin_error_slug_from_name())}
	>
		<Input
			data-testid="certification-framework"
			name="framework"
			required
			placeholder={m.admin_placeholder_framework()}
		/>
	</Field>

	<Field label={m.admin_issuer()}>
		<Input data-testid="certification-issuer" name="issuer" />
	</Field>

	<Button variant="primary" data-testid="certification-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
