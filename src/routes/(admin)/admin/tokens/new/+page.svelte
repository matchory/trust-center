<script lang="ts">
	import { enhance } from '$app/forms';
	import { API_CAPABILITIES } from '$lib/api-types';
	import FormField from '$lib/components/admin/FormField.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<h1 class="mb-6 text-2xl font-semibold">{m.nav_tokens()} · {m.admin_new()}</h1>

{#if form?.token}
	<!-- The one moment the credential exists outside the caller's hands (spec
	     §3.2). Rendered above the form, because after this the page is done. -->
	<div data-testid="token-created" class="mb-6 grid max-w-lg gap-2 rounded border bg-white p-4">
		<span class="text-sm font-medium">{m.admin_token_value()}</span>
		<code data-testid="token-value" class="block break-all rounded bg-neutral-100 p-2 font-mono"
			>{form.token}</code
		>
		<p class="text-sm text-red-700">{m.admin_token_shown_once()}</p>
		<a
			href={localizePath('/admin/tokens', data.locale)}
			data-testid="token-done"
			class="justify-self-start text-sm underline underline-offset-4">{m.nav_tokens()}</a
		>
	</div>
{:else}
	<form method="POST" use:enhance class="grid max-w-lg gap-4 rounded border bg-white p-4">
		<FormField label={m.admin_token_name()}>
			<input
				data-testid="token-name"
				name="name"
				required
				placeholder="crm-sync"
				class="rounded border px-2 py-1 font-mono"
			/>
			<span class="text-xs text-neutral-500">{m.admin_token_name_hint()}</span>
		</FormField>

		<fieldset class="grid gap-1">
			<legend class="text-sm font-medium">{m.admin_token_capabilities()}</legend>
			{#each API_CAPABILITIES as capability (capability)}
				<label class="flex items-center gap-2 text-sm">
					<input
						data-testid="token-capability-{capability}"
						type="checkbox"
						name="capabilities"
						value={capability}
					/>
					<span class="font-mono">{capability}</span>
				</label>
			{/each}
			<span class="text-xs text-neutral-500">{m.admin_token_capabilities_hint()}</span>
		</fieldset>

		{#if data.labels.length > 0}
			<fieldset class="mb-4">
				<legend class="mb-1 text-sm font-medium">{m.admin_token_labels()}</legend>
				<p class="mb-2 text-sm text-neutral-600">{m.admin_token_labels_hint()}</p>
				{#each data.labels as label (label.id)}
					<label class="mr-4 inline-flex items-center gap-2">
						<input
							type="checkbox"
							name="labelIds"
							value={label.id}
							data-testid="token-label-{label.key}"
						/>
						<span class="font-mono text-xs">{label.key}</span>
					</label>
				{/each}
			</fieldset>
		{/if}

		<FormField label={m.admin_token_expiry()}>
			<input
				type="date"
				data-testid="token-expires"
				name="expiresAt"
				class="rounded border px-2 py-1"
			/>
			<span class="text-xs text-neutral-500">{m.admin_token_expiry_hint()}</span>
		</FormField>

		{#if form?.field}
			<p data-testid="error-token" class="text-sm text-red-700">{m.admin_error_required()}</p>
		{/if}

		<button
			data-testid="token-create"
			class="justify-self-start rounded bg-neutral-900 px-3 py-1.5 text-white"
			>{m.admin_new()}</button
		>
	</form>
{/if}
