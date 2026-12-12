<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={`${m.nav_agreements()} · ${m.admin_new()}`} />

<form method="POST" use:enhance={guardSubmit} class="grid max-w-lg gap-4">
	<Panel>
		<div class="grid gap-4">
			<Field
				label={m.admin_name()}
				hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
				error={form?.field === 'name'
					? m.admin_error_required()
					: form?.field === 'slug'
						? form.message === 'duplicate'
							? m.admin_error_slug_taken()
							: m.admin_error_slug_from_name()
						: null}
			>
				<Input data-testid="agreement-name" name="name.{data.defaultLocale}" required />
			</Field>

			<Button variant="primary" data-testid="agreement-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>
