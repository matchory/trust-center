<script lang="ts">
	import { enhance } from '$app/forms';
	import { guarded, guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import ApiClientScopes from '#lib/components/admin/ApiClientScopes.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let principal = $derived(data.principal);
	/**
	 * The saved name through a derived of its own: `Input` keeps a typed value
	 * only until the expression feeding it is read again, and `principal` is a
	 * new object after every submit on this page (disabling, a credential's
	 * forms), which would put the saved name back over an edit not saved yet.
	 * A string compares equal to itself, so an unchanged name moves nothing.
	 */
	let savedName = $derived(principal.name);

	const day = (value: Date | null) => (value ? formatDay(value, data.locale) : null);

	// Kept across a save: the default reset on success would put the checkboxes
	// back to what the page was first rendered with.
	const keepValues = guarded(
		() =>
			async ({ update }) =>
				update({ reset: false })
	);

	const KIND_LABEL = {
		secret: m.admin_api_client_kind_secret,
		bearer: m.admin_api_client_kind_bearer,
		key: m.admin_api_client_kind_key
	};

	function stateOf(credential: { revokedAt: Date | null; expiresAt: Date | null }) {
		// Revoked outranks expired, as on the token list: a revoked credential
		// stays revoked once its expiry passes.
		if (credential.revokedAt)
			return { tone: 'danger' as const, label: m.admin_grant_state_revoked() };
		if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now()) {
			return { tone: 'neutral' as const, label: m.admin_grant_state_expired() };
		}
		return { tone: 'ok' as const, label: m.admin_token_state_active() };
	}

	// The form's refusal for a field, in words. `message` carries the reason
	// where one field has more than one.
	const failed = (field: string) => (form?.field === field ? form : null);

	// Two flags, because the client id and the secret each have a Copy button.
	let copied = $state<'id' | 'secret' | null>(null);

	async function copy(text: string, what: 'id' | 'secret') {
		await navigator.clipboard.writeText(text);
		copied = what;
	}
</script>

<PageHeader title={principal.name} description={principal.description || null}>
	{#snippet actions()}
		<Button href={localizePath('/admin/api-clients', data.locale)} variant="secondary">
			{m.nav_api_clients()}
		</Button>
	{/snippet}
</PageHeader>

{#if !data.apiEnabled}
	<div class="mb-6 max-w-prose">
		<Notice
			tone="warn"
			title={m.admin_api_clients_api_off_title()}
			data-testid="api-clients-api-off"
		>
			{m.admin_api_clients_api_off()}
		</Notice>
	</div>
{/if}

{#if form?.secret}
	<!-- A block, not a modal, for the reason the token reveal is one. It renders
	     only on the `?/addSecret` POST's own response: see the action. -->
	<div class="mb-6 max-w-prose">
		<Notice
			tone="warn"
			title={form.kind === 'bearer'
				? m.admin_api_client_kind_bearer()
				: m.admin_api_client_secret_title()}
			data-testid="credential-secret"
		>
			<div class="grid gap-2">
				<p>{m.admin_api_client_secret_shown_once()}</p>
				<code
					data-testid="credential-secret-value"
					class="block rounded bg-panel-muted p-2 font-mono break-all"
				>
					{form.secret}
				</code>
				<div class="flex items-center gap-3">
					<Button
						size="sm"
						variant="secondary"
						data-testid="credential-secret-copy"
						onclick={() => copy(form!.secret!, 'secret')}
					>
						{copied === 'secret' ? m.admin_token_copied() : m.admin_token_copy()}
					</Button>
					<a
						href={localizePath(`/admin/api-clients/${principal.id}`, data.locale)}
						data-testid="credential-secret-done"
						class="underline underline-offset-4"
					>
						{m.admin_token_done()}
					</a>
				</div>
			</div>
		</Notice>
	</div>
{/if}

<div class="grid max-w-2xl gap-6">
	<Panel title={m.admin_api_client_client_id()}>
		<div class="flex flex-wrap items-center gap-3">
			<code data-testid="api-client-id" class="font-mono break-all">{principal.clientId}</code>
			<Button
				size="sm"
				variant="secondary"
				type="button"
				data-testid="api-client-id-copy"
				onclick={() => copy(principal.clientId, 'id')}
			>
				{copied === 'id' ? m.admin_token_copied() : m.admin_token_copy()}
			</Button>
		</div>
	</Panel>

	<Panel title={m.admin_status()}>
		<div class="flex flex-wrap items-center gap-3">
			<Badge tone={principal.disabled ? 'neutral' : 'ok'} data-testid="api-client-state">
				{principal.disabled ? m.admin_api_client_disabled() : m.admin_api_client_active()}
			</Badge>
			<form method="POST" action="?/setDisabled" use:enhance={guardSubmit}>
				<input type="hidden" name="disabled" value={principal.disabled ? 'false' : 'true'} />
				<Button size="sm" data-testid="api-client-toggle-disabled">
					{principal.disabled ? m.admin_api_client_enable() : m.admin_api_client_disable()}
				</Button>
			</form>
		</div>
		<p class="mt-2 text-sm text-ink-muted">{m.admin_api_client_disabled_hint()}</p>
		<p class="mt-2 text-sm text-ink-muted" data-testid="api-client-last-call">
			{m.admin_api_client_last_call()}: {day(principal.lastCallAt) ?? m.admin_api_client_no_call()}
		</p>
	</Panel>

	<form method="POST" action="?/update" use:enhance={keepValues} class="grid gap-4">
		<Panel title={m.admin_api_client_details()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_api_client_name()}
					error={failed('name') ? m.admin_error_required() : null}
					errorTestId="error-name"
				>
					<Input
						data-testid="api-client-name"
						name="name"
						required
						maxlength={100}
						value={savedName}
					/>
				</Field>

				<Field label={m.admin_api_client_description()}>
					<Textarea
						data-testid="api-client-description"
						name="description"
						maxlength={500}
						rows={3}
						value={principal.description}
					/>
				</Field>

				<ApiClientScopes
					coverage={data.coverage}
					selected={principal.scopes}
					labels={data.labels}
					selectedLabels={principal.labelIds}
					labelsHref={localizePath('/admin/labels', data.locale)}
					error={failed('scopes') ? m.admin_api_client_strong_unconfirmed() : null}
				/>

				<div class="flex items-center gap-3">
					<Button variant="primary" data-testid="api-client-save">{m.admin_save()}</Button>
					{#if form?.saved}
						<span data-testid="api-client-saved" class="text-sm text-ink-muted">
							{m.admin_api_client_saved()}
						</span>
					{/if}
				</div>
			</div>
		</Panel>
	</form>

	<Panel title={m.admin_api_client_credentials()}>
		{#if principal.credentials.length === 0}
			<p data-testid="credentials-empty" class="text-sm text-ink-muted">
				{m.admin_api_client_credentials_empty()}
			</p>
		{:else}
			<ul class="grid gap-3">
				{#each principal.credentials as credential (credential.id)}
					{@const state = stateOf(credential)}
					<li
						data-testid="credential-row-{credential.id}"
						class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
					>
						<span class="font-medium">
							{KIND_LABEL[credential.kind]()}
						</span>
						<Badge tone={state.tone} data-testid="credential-state-{credential.id}">
							{state.label}
						</Badge>
						<span class="text-ink-muted">
							{m.admin_token_created()}: {day(credential.createdAt)}
						</span>
						<span class="text-ink-muted">
							{m.admin_token_expiry()}: {day(credential.expiresAt) ?? m.admin_token_no_expiry()}
						</span>
						<span class="text-ink-muted">
							{m.admin_api_client_last_sign_in()}: {day(credential.lastUsedAt) ??
								m.admin_api_client_no_sign_in()}
						</span>
						{#if !credential.revokedAt}
							<div class="ml-auto">
								<ConfirmAction
									action="?/revoke"
									size="sm"
									testId="credential-revoke-{credential.id}"
									label={m.admin_revoke()}
									sentence={m.admin_api_client_revoke_confirm()}
								>
									{#snippet fields()}
										<input type="hidden" name="credentialId" value={credential.id} />
									{/snippet}
								</ConfirmAction>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		<p class="mt-3 text-sm text-ink-muted">{m.admin_api_client_credentials_hint()}</p>
	</Panel>

	<!-- Not offered while disabled: the store refuses a disabled client a credential. -->
	{#if !principal.disabled}
		<!-- A plain native POST, never `use:enhance`: the secret is returned on this
	     response and the reveal above is dismissed by navigating to the clean
	     address. `addSecret` in `+page.server.ts` says why that is load-bearing. -->
		<form method="POST" action="?/addSecret" class="grid gap-4">
			<Panel title={m.admin_api_client_add_secret()}>
				<div class="grid gap-4">
					<fieldset class="grid gap-2 text-sm">
						<legend class="sr-only">{m.admin_api_client_secret_kind()}</legend>
						<label class="flex items-start gap-2">
							<input
								type="radio"
								name="kind"
								value="secret"
								checked
								data-testid="credential-kind-secret"
							/>
							<span>
								<span class="font-medium">{m.admin_api_client_kind_secret()}</span>:
								{m.admin_api_client_kind_secret_hint()}
							</span>
						</label>
						<label class="flex items-start gap-2">
							<input type="radio" name="kind" value="bearer" data-testid="credential-kind-bearer" />
							<span>
								<span class="font-medium">{m.admin_api_client_kind_bearer()}</span>:
								{m.admin_api_client_kind_bearer_hint()}
							</span>
						</label>
					</fieldset>
					<Field
						label={m.admin_token_expiry()}
						hint={m.admin_api_client_expiry_hint()}
						error={failed('expiresAt')?.message === 'secret'
							? m.admin_api_client_expiry_past()
							: null}
						errorTestId="error-expiresAt"
					>
						<Input type="date" name="expiresAt" data-testid="credential-secret-expires" />
					</Field>
					{#if failed('secret')?.message === 'limit' || failed('secret')?.message === 'disabled'}
						<span data-testid="error-secret" class="text-sm text-danger">
							{failed('secret')?.message === 'disabled'
								? m.admin_api_client_add_disabled()
								: m.admin_api_client_limit()}
						</span>
					{/if}
					<Button variant="primary" data-testid="credential-secret-add" class="justify-self-start">
						{m.admin_api_client_add_secret()}
					</Button>
				</div>
			</Panel>
		</form>

		<form method="POST" action="?/addKey" use:enhance={guardSubmit} class="grid gap-4">
			<Panel title={m.admin_api_client_add_key()}>
				<div class="grid gap-4">
					<Field
						label={m.admin_api_client_jwk()}
						hint={m.admin_api_client_jwk_hint()}
						error={failed('jwk')?.message === 'limit'
							? m.admin_api_client_limit()
							: failed('jwk')?.message === 'disabled'
								? m.admin_api_client_add_disabled()
								: failed('jwk')
									? m.admin_api_client_jwk_invalid()
									: null}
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
					<Field
						label={m.admin_token_expiry()}
						hint={m.admin_api_client_expiry_hint()}
						error={failed('expiresAt')?.message === 'key' ? m.admin_api_client_expiry_past() : null}
						errorTestId="error-key-expiresAt"
					>
						<Input type="date" name="expiresAt" data-testid="credential-key-expires" />
					</Field>
					<Button variant="primary" data-testid="credential-key-add" class="justify-self-start">
						{m.admin_api_client_add_key()}
					</Button>
				</div>
			</Panel>
		</form>
	{/if}

	<p data-testid="api-client-no-delete" class="text-sm text-ink-muted">
		{m.admin_api_client_no_delete()}
	</p>
</div>
