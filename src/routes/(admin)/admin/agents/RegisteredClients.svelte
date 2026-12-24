<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import CopyValue from '#lib/components/admin/CopyValue.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDateTime } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ActionData, PageData } from './$types';

	let {
		clients,
		form,
		locale
	}: { clients: NonNullable<PageData['clients']>; form: ActionData; locale: string } = $props();

	const refused = (field: string) => form?.field === field && !form.clientId;
</script>

<section class="mt-8" data-testid="agents-clients">
	<Panel title={m.admin_agents_clients()}>
		<p class="mb-4 max-w-2xl text-sm text-ink-muted">{m.admin_agents_clients_intro()}</p>
		{#if clients.length > 0}
			<ul class="mb-6 divide-y divide-line text-sm">
				{#each clients as client (client.id)}
					<li class="grid gap-3 py-4 first:pt-0" data-testid="agent-client-{client.id}">
						<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
							<span class="font-medium text-ink">{client.name}</span>
							<span class="text-ink-muted">
								{m.admin_agents_client_meta({
									count: client.liveGrants,
									date: formatDateTime(client.secretSetAt, locale)
								})}
							</span>
						</div>
						<dl class="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_minmax(0,1fr)]">
							<dt class="text-ink-muted">{m.admin_oauth_consent_client_id()}</dt>
							<dd>
								<CopyValue value={client.clientId} data-testid="agent-client-id-{client.id}" />
							</dd>
						</dl>
						<form
							method="POST"
							action="?/setRedirect"
							use:enhance={guardSubmit}
							class="grid max-w-2xl gap-2"
						>
							<input type="hidden" name="clientId" value={client.id} />
							<Field
								label={m.admin_oauth_consent_redirect_uri()}
								hint={client.redirectUri === null
									? m.admin_agents_client_no_redirect()
									: m.admin_agents_client_redirect_change()}
								error={form?.field === 'clientRedirect' && form.clientId === client.id
									? m.admin_agents_client_redirect_invalid()
									: null}
								errorTestId="error-client-redirect-{client.id}"
							>
								<Input
									name="redirectUri"
									type="url"
									required
									value={client.redirectUri ?? ''}
									data-testid="agent-client-redirect-{client.id}"
								/>
							</Field>
							<Button
								size="sm"
								class="justify-self-start"
								data-testid="agent-client-redirect-save-{client.id}"
							>
								{m.admin_agents_client_redirect_save()}
							</Button>
						</form>
						<div class="flex flex-wrap items-start gap-3">
							<form method="POST" action="?/replaceSecret">
								<input type="hidden" name="clientId" value={client.id} />
								<Button size="sm" data-testid="agent-client-replace-{client.id}">
									{m.admin_agents_client_replace()}
								</Button>
							</form>
							<ConfirmAction
								action="?/deleteClient"
								label={m.admin_delete()}
								accessibleLabel={m.admin_agents_client_delete_label({ name: client.name })}
								sentence={m.admin_agents_client_delete_confirm({ name: client.name })}
								size="sm"
								testId="agent-client-delete-{client.id}"
							>
								{#snippet fields()}
									<input type="hidden" name="clientId" value={client.id} />
								{/snippet}
							</ConfirmAction>
						</div>
						<p class="text-ink-muted">{m.admin_agents_client_replace_hint()}</p>
					</li>
				{/each}
			</ul>
		{/if}
		<form method="POST" action="?/registerClient" class="grid max-w-2xl gap-3">
			<Field
				label={m.admin_agents_client_name()}
				hint={m.admin_agents_client_name_hint()}
				error={refused('clientName') ? m.admin_agents_client_name_invalid() : null}
				errorTestId="error-client-name"
			>
				<Input
					name="name"
					required
					maxlength={80}
					value={form?.values?.name ?? ''}
					data-testid="agent-client-name"
				/>
			</Field>
			<Field
				label={m.admin_oauth_consent_redirect_uri()}
				hint={m.admin_agents_client_redirect_hint()}
				error={refused('clientRedirect') ? m.admin_agents_client_redirect_invalid() : null}
				errorTestId="error-client-redirect"
			>
				<Input
					name="redirectUri"
					type="url"
					value={form?.values?.redirectUri ?? ''}
					data-testid="agent-client-redirect"
				/>
			</Field>
			<Button variant="primary" class="justify-self-start" data-testid="agent-client-register">
				{m.admin_agents_client_register()}
			</Button>
		</form>
	</Panel>
</section>
