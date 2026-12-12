<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { CONTROL_STATUSES } from '#lib/content-types.ts';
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
		label={m.admin_title()}
		hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
		error={form?.field === 'title'
			? m.admin_error_required()
			: form?.field === 'slug'
				? form.message === 'duplicate'
					? m.admin_error_slug_taken()
					: m.admin_error_slug_from_name()
				: null}
	>
		<Input data-testid="control-title" name="title.{data.defaultLocale}" required />
	</Field>

	<!-- The one way this field fails: the group was deleted after the page
	     loaded, and the operation names the field (`foreignKeyFields`). -->
	<Field
		label={m.admin_group()}
		error={form?.field === 'groupId' ? m.admin_error_missing_group() : null}
	>
		<Select data-testid="control-group" name="groupId" required>
			{#each data.groups as group (group.id)}
				<option value={group.id}>
					{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
				</option>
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

	<Button variant="primary" data-testid="control-create" class="justify-self-start">
		{m.admin_new()}
	</Button>
</form>
