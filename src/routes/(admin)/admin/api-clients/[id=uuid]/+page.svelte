<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { apiScopeLabel } from '#lib/admin/words.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import ApiScopeDetails from '#lib/components/admin/ApiScopeDetails.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import CopyValue from '#lib/components/admin/CopyValue.svelte';
	import SecretReveal from '#lib/components/admin/SecretReveal.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ApiOffNotice from '../ApiOffNotice.svelte';
	import AddCredential from './AddCredential.svelte';
	import type { PageData, PageProps } from './$types';

	type Credential = PageData['principal']['credentials'][number];

	let { data, form }: PageProps = $props();

	const principal = $derived(data.principal);
	const live = $derived(principal.credentials.filter(({ state }) => state === 'active'));
	const past = $derived(principal.credentials.filter(({ state }) => state !== 'active'));

	const href = $derived(localizePath(`/admin/api-clients/${principal.id}`, data.locale));

	const blocked = $derived(
		principal.disabled
			? m.admin_api_client_add_disabled()
			: live.length >= data.credentialLimit
				? m.admin_api_client_limit()
				: null
	);
	const REFUSED = ['secret', 'jwk', 'expiresAt'];
	const adding = $derived(
		!blocked &&
			(page.url.searchParams.get('add') === 'credential' || REFUSED.includes(form?.field ?? ''))
	);

	const day = (value: Date | null) => (value ? formatDay(value, data.locale) : null);

	const KIND_LABEL = {
		secret: m.admin_api_client_kind_secret,
		bearer: m.admin_api_client_kind_bearer,
		key: m.admin_api_client_kind_key
	};

	const STATE = {
		active: { tone: 'ok', label: m.admin_token_state_active },
		expired: { tone: 'neutral', label: m.admin_grant_state_expired },
		revoked: { tone: 'danger', label: m.admin_grant_state_revoked }
	} as const;
</script>

{#snippet credentialList(credentials: Credential[])}
	<ul class="divide-y divide-line">
		{#each credentials as credential (credential.id)}
			{@const state = STATE[credential.state]}
			<li
				data-testid="credential-row-{credential.id}"
				class="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 text-sm first:pt-0 last:pb-0"
			>
				<div class="grid min-w-0 grow gap-1">
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-base font-medium">{KIND_LABEL[credential.kind]()}</span>
						<Badge tone={state.tone} data-testid="credential-state-{credential.id}">
							{state.label()}
						</Badge>
					</div>
					<div class="flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
						<span>{m.admin_token_created()}: {day(credential.createdAt)}</span>
						<span>
							{#if credential.expiresAt}
								{m.admin_token_expiry()}: {day(credential.expiresAt)}
							{:else}
								{m.admin_token_no_expiry()}
							{/if}
						</span>
						<span>
							{#if credential.lastUsedAt}
								{m.admin_api_client_last_sign_in()}: {day(credential.lastUsedAt)}
							{:else}
								{m.admin_api_client_no_sign_in()}
							{/if}
						</span>
					</div>
				</div>
				{#if credential.state === 'active'}
					<ConfirmAction
						action="?/revoke"
						size="sm"
						testId="credential-revoke-{credential.id}"
						label={m.admin_revoke()}
						sentence={m.admin_api_client_revoke_confirm()}
						overlay
					>
						{#snippet fields()}
							<input type="hidden" name="credentialId" value={credential.id} />
						{/snippet}
					</ConfirmAction>
				{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<PageHeader title={principal.name} description={principal.description || null}>
	{#snippet actions()}
		<div class="flex flex-wrap items-start gap-2">
			<Button href="{href}/edit" data-testid="api-client-edit">{m.admin_api_client_edit()}</Button>
			{#if principal.disabled}
				<form method="POST" action="?/setDisabled" use:enhance={guardSubmit}>
					<input type="hidden" name="disabled" value="false" />
					<Button data-testid="api-client-enable">{m.admin_api_client_enable()}</Button>
				</form>
			{:else}
				<ConfirmAction
					action="?/setDisabled"
					testId="api-client-disable"
					label={m.admin_api_client_disable()}
					sentence={m.admin_api_client_disabled_hint()}
					overlay
				>
					{#snippet fields()}<input type="hidden" name="disabled" value="true" />{/snippet}
				</ConfirmAction>
			{/if}
		</div>
	{/snippet}
</PageHeader>

<ApiOffNotice enabled={data.apiEnabled} />

{#if form?.secret}
	<SecretReveal
		title={KIND_LABEL[form.kind]()}
		secret={form.secret}
		doneHref={href}
		testId="credential-secret"
	/>
{/if}

<div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
	<div class="grid min-w-0 gap-6">
		<Panel
			title={m.admin_api_client_credentials()}
			help={{
				title: m.admin_api_client_credentials_help_title(),
				body: m.admin_api_client_credentials_hint()
			}}
		>
			{#snippet actions()}
				{#if blocked}
					<Button
						type="button"
						size="sm"
						disabled
						aria-describedby="credential-blocked"
						data-testid="credential-add"
					>
						{m.admin_api_client_add_credential()}
					</Button>
				{:else if !adding}
					<Button
						href="{href}?add=credential"
						size="sm"
						variant={live.length === 0 ? 'primary' : 'secondary'}
						data-sveltekit-reset={false}
						data-testid="credential-add"
					>
						{m.admin_api_client_add_credential()}
					</Button>
				{/if}
			{/snippet}
			<div class="grid gap-4">
				{#if live.length === 0}
					<p data-testid="credentials-empty" class="text-sm text-ink-muted">
						{m.admin_api_client_credentials_empty()}
					</p>
				{/if}
				{#if adding}<AddCredential {form} cancelHref={href} />{/if}
				{#if live.length > 0}{@render credentialList(live)}{/if}
				{#if blocked}
					<p
						id="credential-blocked"
						data-testid="credential-blocked"
						class="text-sm text-ink-muted"
					>
						{blocked}
					</p>
				{/if}
				{#if past.length > 0}
					<details data-testid="credentials-past" class="border-t border-line pt-4">
						<summary class="w-fit cursor-pointer text-sm text-ink-muted">
							{m.admin_api_client_credentials_past({ count: past.length })}
						</summary>
						<div class="mt-3">{@render credentialList(past)}</div>
					</details>
				{/if}
			</div>
		</Panel>

		<Panel title={m.admin_api_client_access()}>
			<div class="grid gap-4">
				{#if principal.scopes.length === 0}
					<p class="text-sm text-ink-muted" data-testid="api-client-access-empty">
						{m.admin_api_client_access_empty()}
					</p>
				{:else}
					<ul class="flex flex-wrap gap-2" data-testid="api-client-access">
						{#each principal.scopes as scope (scope)}
							<li>
								<Badge tone={scope === 'content:publish' ? 'warn' : 'neutral'}>
									{apiScopeLabel(scope)}
								</Badge>
							</li>
						{/each}
					</ul>
					{#if principal.scopes.includes('facts:write')}
						<p class="text-sm" data-testid="api-client-access-labels">
							{#if principal.labels.length > 0}
								<span class="text-ink-muted">{m.admin_token_labels()}:</span>
								{principal.labels.join(', ')}
							{:else}
								<span class="text-ink-muted">{m.admin_api_client_labels_none()}</span>
							{/if}
						</p>
					{/if}
					<ApiScopeDetails
						title={m.admin_api_client_access_allows()}
						scopes={principal.scopes}
						coverage={data.coverage}
					/>
				{/if}
			</div>
		</Panel>
	</div>

	<div class="grid grid-cols-1 gap-4">
		<Panel
			title={m.admin_status()}
			help={{ title: m.admin_api_client_deleting(), body: m.admin_api_client_no_delete() }}
		>
			<dl
				class="grid gap-4 text-sm [&_dd]:mt-1 [&_dd]:text-ink [&_dt]:font-medium [&_dt]:text-ink-muted"
			>
				<div>
					<dt class="sr-only">{m.admin_status()}</dt>
					<dd>
						<Badge tone={principal.disabled ? 'neutral' : 'ok'} data-testid="api-client-state">
							{principal.disabled ? m.admin_api_client_disabled() : m.admin_api_client_active()}
						</Badge>
					</dd>
				</div>
				<div>
					<dt>{m.admin_api_client_client_id()}</dt>
					<dd><CopyValue value={principal.clientId} data-testid="api-client-id" /></dd>
				</div>
				<div>
					<dt>{m.admin_api_client_last_call()}</dt>
					<dd data-testid="api-client-last-call">
						{day(principal.lastCallAt) ?? m.admin_api_client_no_call()}
					</dd>
				</div>
				<div>
					<dt>{m.admin_api_client_credentials()}</dt>
					<dd data-testid="api-client-live">
						{m.admin_api_client_credentials_live({
							count: live.length,
							limit: data.credentialLimit
						})}
					</dd>
				</div>
			</dl>
		</Panel>

		<HistoryPanel
			entries={data.history}
			subject={{ type: 'service_principal', id: principal.id }}
		/>
	</div>
</div>
