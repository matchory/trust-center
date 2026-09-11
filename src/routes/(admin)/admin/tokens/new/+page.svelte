<script lang="ts">
	import { page } from '$app/state';
	import { API_CAPABILITIES } from '$lib/api-types';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The rejected mint comes back as a redirect carrying the field name, not as
	// an action result — this route has no action to return one. See the `mint`
	// action for why the form is unenhanced and what that costs.
	let rejectedField = $derived(page.url.searchParams.get('error'));
</script>

<PageHeader title={`${m.nav_tokens()} · ${m.admin_new()}`} />

<!-- Posts to the *list* route (spec §9.7), so the response renders the list
     with the reveal above the table. An absolute route path rather than a
     relative `?/mint`, because the action is not on this route — and no
     `use:enhance`, because kit applies a cross-route action result only when
     the pathnames match and would otherwise discard the one credential this
     form exists to produce. -->
<form
	method="POST"
	action={`${localizePath('/admin/tokens', data.locale)}?/mint`}
	class="grid max-w-lg gap-4"
>
	<Panel>
		<div class="grid gap-4">
			<Field label={m.admin_token_name()}>
				<Input
					data-testid="token-name"
					name="name"
					required
					placeholder="crm-sync"
					class="font-mono"
				/>
				<span class="text-sm text-ink-muted">{m.admin_token_name_hint()}</span>
			</Field>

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
				<span class="text-sm text-ink-muted">{m.admin_token_capabilities_hint()}</span>
			</fieldset>

			{#if data.labels.length > 0}
				<fieldset class="mb-4">
					<legend class="mb-1 text-sm font-medium">{m.admin_token_labels()}</legend>
					<p class="mb-2 text-sm text-ink-muted">{m.admin_token_labels_hint()}</p>
					{#each data.labels as label (label.id)}
						<label class="mr-4 inline-flex items-center gap-2">
							<input
								type="checkbox"
								name="labelIds"
								value={label.id}
								data-testid="token-label-{label.key}"
							/>
							<span class="font-mono text-sm">{label.key}</span>
						</label>
					{/each}
				</fieldset>
			{/if}

			<Field label={m.admin_token_expiry()}>
				<Input type="date" data-testid="token-expires" name="expiresAt" />
				<span class="text-sm text-ink-muted">{m.admin_token_expiry_hint()}</span>
			</Field>

			{#if rejectedField}
				<p data-testid="error-token" class="text-sm text-danger">{m.admin_error_required()}</p>
			{/if}

			<Button variant="primary" data-testid="token-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>
