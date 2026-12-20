<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let copied = $state<'url' | 'secret' | null>(null);

	async function copy(text: string, what: 'url' | 'secret') {
		await navigator.clipboard.writeText(text);
		copied = what;
	}
</script>

<PageHeader title={m.admin_sign_in_settings()} description={m.admin_sign_in_description()} />

{#if !data.scimEnabled}
	<div class="mb-6 max-w-prose">
		<Notice tone="warn" title={m.admin_scim_off_title()} data-testid="scim-off">
			{m.admin_scim_off()}
		</Notice>
	</div>
{/if}

{#if form?.secret}
	<!-- Renders only on the `?/createSecret` POST's own response: see the action. -->
	<div class="mb-6 max-w-prose">
		<Notice tone="warn" title={m.admin_scim_secret_title()} data-testid="scim-secret">
			<div class="grid gap-2">
				<p>{m.admin_api_client_secret_shown_once()}</p>
				<code
					data-testid="scim-secret-value"
					class="block rounded bg-panel-muted p-2 font-mono break-all"
				>
					{form.secret}
				</code>
				<div class="flex items-center gap-3">
					<Button size="sm" variant="secondary" onclick={() => copy(form!.secret!, 'secret')}>
						{copied === 'secret' ? m.admin_token_copied() : m.admin_token_copy()}
					</Button>
					<a
						href={localizePath('/admin/settings/sign-in', data.locale)}
						data-testid="scim-secret-done"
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
	<Panel title={m.admin_scim_endpoint()}>
		<div class="flex flex-wrap items-center gap-3">
			<code data-testid="scim-url" class="font-mono break-all">{data.scimUrl}</code>
			<Button size="sm" variant="secondary" type="button" onclick={() => copy(data.scimUrl, 'url')}>
				{copied === 'url' ? m.admin_token_copied() : m.admin_token_copy()}
			</Button>
		</div>
		<p class="mt-2 text-sm text-ink-muted">{m.admin_scim_endpoint_hint()}</p>
	</Panel>

	<Panel title={m.admin_scim_secrets()}>
		{#if data.secrets.length === 0}
			<p data-testid="scim-secrets-empty" class="text-sm text-ink-muted">
				{m.admin_scim_secrets_empty()}
			</p>
		{:else}
			<ul class="grid gap-3">
				{#each data.secrets as secret (secret.id)}
					<li
						data-testid="scim-secret-row-{secret.id}"
						class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
					>
						<Badge tone={secret.revokedAt ? 'danger' : 'ok'}>
							{secret.revokedAt ? m.admin_grant_state_revoked() : m.admin_token_state_active()}
						</Badge>
						<span class="text-ink-muted">
							{m.admin_token_created()}: {formatDay(secret.createdAt, data.locale)}
						</span>
						<span class="text-ink-muted">
							{m.admin_scim_secret_last_used()}: {secret.lastUsedAt
								? formatDay(secret.lastUsedAt, data.locale)
								: m.admin_scim_secret_never_used()}
						</span>
						{#if !secret.revokedAt}
							<form method="POST" action="?/revokeSecret" use:enhance={guardSubmit} class="ml-auto">
								<input type="hidden" name="id" value={secret.id} />
								<Button size="sm" data-testid="scim-secret-revoke-{secret.id}">
									{m.admin_revoke()}
								</Button>
							</form>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		<p class="mt-3 text-sm text-ink-muted">{m.admin_scim_secrets_hint()}</p>

		<!-- Native, never `use:enhance`: `createSecret` in `+page.server.ts` says why. -->
		<form method="POST" action="?/createSecret" class="mt-4 grid gap-2">
			{#if form?.field === 'secret'}
				<span data-testid="error-secret" class="text-sm text-danger">
					{m.admin_scim_secret_limit()}
				</span>
			{/if}
			<Button variant="primary" data-testid="scim-secret-create" class="justify-self-start">
				{m.admin_scim_secret_create()}
			</Button>
		</form>
	</Panel>
</div>
