<script lang="ts">
	import Badge from '#lib/components/ui/Badge.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import CopyButton from '#lib/components/admin/CopyButton.svelte';
	import SecretReveal from '#lib/components/admin/SecretReveal.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const roles = $derived([
		{ key: 'admin', label: m.admin_role_admin(), group: data.idp.adminGroup },
		{ key: 'approver', label: m.admin_role_approver(), group: data.idp.approverGroup },
		{ key: 'contributor', label: m.admin_role_contributor(), group: data.idp.contributorGroup }
	]);
</script>

{#snippet secretList()}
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
					<div class="ml-auto">
						<ConfirmAction
							action="?/revokeSecret"
							size="sm"
							testId="scim-secret-revoke-{secret.id}"
							label={m.admin_revoke()}
							sentence={m.admin_scim_secret_revoke_confirm()}
						>
							{#snippet fields()}
								<input type="hidden" name="id" value={secret.id} />
							{/snippet}
						</ConfirmAction>
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<PageHeader title={m.admin_sign_in_settings()} description={m.admin_sign_in_description()} />

{#if form?.secret}
	<SecretReveal
		title={m.admin_scim_secret_title()}
		secret={form.secret}
		doneHref={localizePath('/admin/settings/sign-in', data.locale)}
		testId="scim-secret"
	/>
{/if}

<div class="grid max-w-2xl gap-6">
	<Panel title={m.admin_idp_title()} description={m.admin_idp_hint()}>
		<DescriptionList>
			<dt>{m.admin_idp_issuer()}</dt>
			<dd class="flex flex-wrap items-center gap-3">
				<code data-testid="idp-issuer" class="font-mono wrap-anywhere">{data.idp.issuer}</code>
				<CopyButton text={data.idp.issuer} />
			</dd>
			<dt>{m.admin_idp_client_id()}</dt>
			<dd>
				<code data-testid="idp-client-id" class="font-mono wrap-anywhere">{data.idp.clientId}</code>
			</dd>
			<dt>{m.admin_idp_client_secret()}</dt>
			<dd data-testid="idp-client-secret">{m.admin_idp_client_secret_set()}</dd>
			<dt>{m.admin_idp_redirect_uri()}</dt>
			<dd class="grid gap-1">
				<span class="flex flex-wrap items-center gap-3">
					<code data-testid="idp-redirect-uri" class="font-mono wrap-anywhere">
						{data.idp.redirectUri}
					</code>
					<CopyButton text={data.idp.redirectUri} />
				</span>
				<span class="text-sm text-ink-muted">{m.admin_idp_redirect_uri_hint()}</span>
			</dd>
			<dt>{m.admin_idp_scopes()}</dt>
			<dd><code data-testid="idp-scopes" class="font-mono">{data.idp.scopes}</code></dd>
			<dt>{m.admin_idp_username_claim()}</dt>
			<dd>
				<code data-testid="idp-username-claim" class="font-mono">{data.idp.usernameClaim}</code>
			</dd>
			<dt>{m.admin_idp_groups_claim()}</dt>
			<dd><code data-testid="idp-groups-claim" class="font-mono">{data.idp.groupsClaim}</code></dd>
		</DescriptionList>
	</Panel>

	<Panel title={m.admin_idp_roles()} description={m.admin_idp_roles_hint()}>
		<DescriptionList>
			{#each roles as role (role.key)}
				<dt>{role.label}</dt>
				<dd data-testid="idp-role-{role.key}">
					{#if role.group}
						<code class="font-mono wrap-anywhere">{role.group}</code>
					{:else}
						<span class="text-ink-muted">{m.admin_idp_group_not_set()}</span>
					{/if}
				</dd>
			{/each}
		</DescriptionList>
	</Panel>

	{#if !data.scimEnabled}
		<Panel title={m.admin_scim_title()}>
			<p data-testid="scim-off" class="text-sm text-ink-muted">{m.admin_scim_off_sentence()}</p>
			{#if data.secrets.length > 0}
				<div class="mt-4 grid gap-3" data-testid="scim-off-secrets">
					<p class="text-sm">{m.admin_scim_off_secrets()}</p>
					{@render secretList()}
				</div>
			{/if}
		</Panel>
	{:else}
		<Panel title={m.admin_scim_endpoint()}>
			<div class="flex flex-wrap items-center gap-3">
				<code data-testid="scim-url" class="font-mono wrap-anywhere">{data.scimUrl}</code>
				<CopyButton text={data.scimUrl!} />
			</div>
			<p class="mt-2 text-sm text-ink-muted">{m.admin_scim_endpoint_hint()}</p>
		</Panel>

		<Panel title={m.admin_scim_secrets()}>
			{#if data.secrets.length === 0}
				<p data-testid="scim-secrets-empty" class="text-sm text-ink-muted">
					{m.admin_scim_secrets_empty()}
				</p>
			{:else}
				{@render secretList()}
			{/if}
			<p class="mt-3 text-sm text-ink-muted">{m.admin_scim_secrets_hint()}</p>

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
	{/if}
</div>
