<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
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
	<Field
		label={m.admin_posture_label()}
		hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
		error={form?.field === 'label'
			? m.admin_error_required()
			: form?.field === 'slug'
				? form.message === 'duplicate'
					? m.admin_error_slug_taken()
					: m.admin_error_slug_from_name()
				: null}
	>
		<Input data-testid="posture-label" name="label.{data.defaultLocale}" required />
	</Field>

	<Field
		label={m.admin_posture_statement()}
		error={form?.field === 'statement' ? m.admin_error_required() : null}
	>
		<Textarea data-testid="posture-statement" name="statement.{data.defaultLocale}" required />
	</Field>

	<Button variant="primary" data-testid="posture-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
