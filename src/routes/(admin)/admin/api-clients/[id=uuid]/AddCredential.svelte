<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import OptionCard from '#lib/components/admin/OptionCard.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { ActionData } from './$types';

	let { form, cancelHref }: { form: ActionData; cancelHref: string } = $props();

	const SECRET_FORM = 'credential-secret-form';

	const pastExpiry = $derived(form?.field === 'expiresAt' ? form.message : null);
	const kind = $derived(
		form?.field === 'jwk' || pastExpiry === 'key'
			? 'key'
			: form?.values?.kind === 'bearer'
				? 'bearer'
				: 'secret'
	);
</script>

{#snippet expiry(of: 'secret' | 'key', errorTestId: string)}
	<div class="group/expiry grid gap-3">
		<label class="flex items-center gap-2 text-sm">
			<input
				type="checkbox"
				name="expires"
				defaultChecked={pastExpiry === of}
				data-testid="credential-{of}-expires-on"
			/>
			{m.admin_api_client_expiry_set()}
		</label>
		<div class="hidden max-w-60 group-has-[[name=expires]:checked]/expiry:block">
			<Field
				label={m.admin_api_client_expiry_until()}
				error={pastExpiry === of ? m.admin_api_client_expiry_past() : null}
				{errorTestId}
			>
				<Input
					type="date"
					name="expiresAt"
					value={pastExpiry === of ? form?.values?.expiresAt : ''}
					data-testid="credential-{of}-expires"
				/>
			</Field>
		</div>
	</div>
{/snippet}

{#snippet cancel()}
	<Button href={cancelHref} variant="ghost" data-testid="credential-cancel">
		{m.admin_cancel()}
	</Button>
{/snippet}

<section
	class="group/add grid gap-5 rounded-lg border border-line bg-panel-muted p-4"
	aria-label={m.admin_api_client_add_credential()}
	data-testid="credential-add-panel"
>
	<!-- Each choice belongs to the secret's form, though one of them reveals the key's: the two post
	     differently, and forms cannot nest. -->
	<fieldset class="grid gap-2 md:grid-cols-3">
		<legend class="mb-2 text-sm font-medium">{m.admin_api_client_kind()}</legend>
		<OptionCard
			type="radio"
			name="kind"
			value="secret"
			form={SECRET_FORM}
			checked={kind === 'secret'}
			title={m.admin_api_client_kind_secret()}
			hint={m.admin_api_client_kind_secret_hint()}
			data-testid="credential-kind-secret"
		>
			<Badge tone="info">{m.admin_api_client_recommended()}</Badge>
		</OptionCard>
		<OptionCard
			type="radio"
			name="kind"
			value="bearer"
			form={SECRET_FORM}
			checked={kind === 'bearer'}
			title={m.admin_api_client_kind_bearer()}
			hint={m.admin_api_client_kind_bearer_hint()}
			data-testid="credential-kind-bearer"
		/>
		<OptionCard
			type="radio"
			name="kind"
			value="key"
			form={SECRET_FORM}
			checked={kind === 'key'}
			title={m.admin_api_client_kind_key()}
			hint={m.admin_api_client_kind_key_hint()}
			data-testid="credential-kind-key"
		/>
	</fieldset>

	<!-- Never `use:enhance`: the secret exists only in this response, and a real navigation to the clean
	     address is what dismisses it. -->
	<form
		id={SECRET_FORM}
		method="POST"
		action="?/addSecret"
		class="grid gap-5 group-has-[[value=key]:checked]/add:hidden"
	>
		{@render expiry('secret', 'error-expiresAt')}
		<div class="flex flex-wrap items-center gap-2">
			<Button variant="primary" data-testid="credential-secret-add">
				{m.admin_api_client_create_secret()}
			</Button>
			{@render cancel()}
		</div>
	</form>

	<form
		method="POST"
		action="?/addKey"
		use:enhance={guardSubmit}
		class="hidden gap-5 group-has-[[value=key]:checked]/add:grid"
	>
		<Field
			label={m.admin_api_client_jwk()}
			hint={m.admin_api_client_jwk_hint()}
			error={form?.field === 'jwk' && !form.message ? m.admin_api_client_jwk_invalid() : null}
			errorTestId="error-jwk"
		>
			<Textarea
				data-testid="credential-jwk"
				name="jwk"
				rows={5}
				required
				class="font-mono"
				spellcheck="false"
			/>
		</Field>
		{@render expiry('key', 'error-key-expiresAt')}
		<div class="flex flex-wrap items-center gap-2">
			<Button variant="primary" data-testid="credential-key-add">
				{m.admin_api_client_add_key()}
			</Button>
			{@render cancel()}
		</div>
	</form>
</section>
