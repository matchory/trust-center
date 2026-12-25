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

	type Client = NonNullable<PageData['clients']>[number];

	let {
		clients,
		form,
		locale,
		registering,
		registerHref,
		closeHref,
		keep
	}: {
		clients: Client[];
		form: ActionData;
		locale: string;
		registering: boolean;
		registerHref: string;
		closeHref: string;
		/** Added to the address a secret's form posts to, since its answer is a page of its own. */
		keep: string;
	} = $props();

	const refused = (field: string) => form?.field === field && !form.clientId;
	const open = $derived(registering || refused('clientName') || refused('clientRedirect'));
	const redirectRefused = (client: Client) =>
		form?.field === 'clientRedirect' && form.clientId === client.id;
</script>

{#snippet redirectForm(client: Client)}
	<form method="POST" action="?/setRedirect" use:enhance={guardSubmit} class="grid max-w-xl gap-2">
		<input type="hidden" name="clientId" value={client.id} />
		<Field
			label={m.admin_oauth_consent_redirect_uri()}
			hint={client.redirectUri === null
				? m.admin_agents_client_no_redirect()
				: m.admin_agents_client_redirect_change()}
			error={redirectRefused(client) ? m.admin_agents_client_redirect_invalid() : null}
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
{/snippet}

<section data-testid="agents-clients">
	<Panel
		title={m.admin_agents_clients()}
		help={clients.length > 0
			? { title: m.admin_agents_client_who(), body: m.admin_agents_clients_intro() }
			: null}
	>
		{#snippet actions()}
			{#if !open}
				<Button
					href={registerHref}
					size="sm"
					data-sveltekit-reset={false}
					data-testid="agent-client-add"
				>
					{m.admin_agents_client_register()}
				</Button>
			{/if}
		{/snippet}
		<div class="grid gap-4">
			{#if clients.length === 0}
				<p class="max-w-prose text-sm text-ink-muted">{m.admin_agents_clients_intro()}</p>
			{/if}
			{#if open}
				<!-- Never `use:enhance`: the answer holds the secret, which leaving the page must drop. -->
				<form
					method="POST"
					action="?/registerClient{keep}"
					class="grid gap-4 rounded-lg border border-line bg-panel-muted p-4"
					data-testid="agent-client-form"
				>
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
					<div class="flex flex-wrap items-center gap-2">
						<Button variant="primary" data-testid="agent-client-register">
							{m.admin_agents_client_register()}
						</Button>
						<Button href={closeHref} variant="ghost" data-sveltekit-reset={false}>
							{m.admin_cancel()}
						</Button>
					</div>
				</form>
			{/if}
			{#if clients.length > 0}
				<ul class="divide-y divide-line text-sm">
					{#each clients as client (client.id)}
						<li
							class="grid grid-cols-1 gap-3 py-4 first:pt-0 last:pb-0"
							data-testid="agent-client-{client.id}"
						>
							<div class="flex flex-wrap items-start gap-3">
								<div class="grid min-w-0 grow basis-60 gap-1">
									<span class="text-base font-medium wrap-anywhere text-ink">{client.name}</span>
									<div class="flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
										<span>{m.admin_agents_client_connections({ count: client.liveGrants })}</span>
										<span>
											{m.admin_agents_client_secret_from({
												date: formatDateTime(client.secretSetAt, locale)
											})}
										</span>
									</div>
								</div>
								<div class="flex flex-wrap items-start gap-2">
									<ConfirmAction
										action="?/replaceSecret{keep}"
										label={m.admin_agents_client_replace()}
										sentence={m.admin_agents_client_replace_hint()}
										size="sm"
										tone="neutral"
										testId="agent-client-replace-{client.id}"
										overlay
										native
									>
										{#snippet fields()}
											<input type="hidden" name="clientId" value={client.id} />
										{/snippet}
									</ConfirmAction>
									<ConfirmAction
										action="?/deleteClient"
										label={m.admin_delete()}
										accessibleLabel={m.admin_agents_client_delete_label({ name: client.name })}
										sentence={m.admin_agents_client_delete_confirm({ name: client.name })}
										size="sm"
										testId="agent-client-delete-{client.id}"
										overlay
									>
										{#snippet fields()}
											<input type="hidden" name="clientId" value={client.id} />
										{/snippet}
									</ConfirmAction>
								</div>
							</div>
							<dl
								class="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[max-content_minmax(0,1fr)] sm:items-baseline [&_dt]:text-ink-muted"
							>
								<dt>{m.admin_oauth_consent_client_id()}</dt>
								<dd>
									<CopyValue value={client.clientId} data-testid="agent-client-id-{client.id}" />
								</dd>
								{#if client.redirectUri !== null}
									<dt>{m.admin_oauth_consent_redirect_uri()}</dt>
									<dd class="grid grid-cols-1 gap-1">
										<span class="wrap-anywhere" data-testid="agent-client-address-{client.id}">
											{client.redirectUri}
										</span>
										{#key client.redirectUri}
											<details open={redirectRefused(client)}>
												<summary
													class="w-fit cursor-pointer text-accent"
													data-testid="agent-client-change-{client.id}"
												>
													{m.admin_agents_client_change()}
												</summary>
												<div class="mt-3">{@render redirectForm(client)}</div>
											</details>
										{/key}
									</dd>
								{/if}
							</dl>
							{#if client.redirectUri === null}
								<div class="rounded-lg border border-warn/30 bg-warn-surface p-4">
									{@render redirectForm(client)}
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</Panel>
</section>
