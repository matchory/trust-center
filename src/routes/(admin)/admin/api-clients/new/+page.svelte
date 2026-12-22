<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import ApiClientScopes from '#lib/components/admin/ApiClientScopes.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_new_api_client_title()} />

<form method="POST" action="?/create" use:enhance={guardSubmit} class="grid max-w-2xl gap-4">
	<Panel>
		<div class="grid gap-4">
			<Field
				label={m.admin_api_client_name()}
				error={form?.field === 'name' ? m.admin_error_required() : null}
				errorTestId="error-name"
			>
				<Input data-testid="api-client-name" name="name" required maxlength={100} />
			</Field>

			<Field label={m.admin_api_client_description()}>
				<Textarea
					data-testid="api-client-description"
					name="description"
					maxlength={500}
					rows={3}
				/>
			</Field>

			<ApiClientScopes
				coverage={data.coverage}
				labels={data.labels}
				labelsHref={localizePath('/admin/labels', data.locale)}
				error={form?.field === 'scopes' && form?.message === 'strong_unconfirmed'
					? m.admin_api_client_strong_unconfirmed()
					: null}
			/>

			<Button variant="primary" data-testid="api-client-create" class="justify-self-start">
				{m.admin_create()}
			</Button>
		</div>
	</Panel>
</form>
