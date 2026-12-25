<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import AuditSinkPanel from './AuditSinkPanel.svelte';
	import EgressOffNotice from '#lib/components/admin/egress/EgressOffNotice.svelte';
	import EndpointRow from '#lib/components/admin/egress/EndpointRow.svelte';
	import EndpointFormError from '#lib/components/admin/egress/EndpointFormError.svelte';
	import { FORM_ERRORS } from './form-errors';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let listHref = $derived(localizePath('/admin/settings/integrations', data.locale));
	// Without JavaScript a refused create answers at the action's address, which has no `?new`.
	let creating = $derived(data.creating || !!form?.field);
</script>

<PageHeader title={m.admin_integrations()}>
	{#snippet actions()}
		{#if !creating}
			<Button variant="primary" href="{listHref}?new" data-testid="endpoint-new">
				{m.admin_new()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if data.eventsStopped}
	<p
		data-testid="integrations-events-stopped"
		class="mb-6 rounded-md border border-danger bg-danger-surface p-3 text-sm text-danger"
	>
		{m.admin_events_stopped_notice({ command: 'tools/rebuild-activity-ids.js' })}
	</p>
{/if}

<EgressOffNotice enabled={data.egressEnabled} />

{#if creating}
	<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid max-w-2xl gap-3">
		<Panel title={m.admin_integrations_new()}>
			<div class="grid gap-3">
				<Field label={m.admin_integrations_name()}>
					<Input
						data-testid="endpoint-name"
						name="name"
						value={form?.values?.name ?? ''}
						required
					/>
				</Field>

				<Field label={m.admin_integrations_url()}>
					<Input
						data-testid="endpoint-url"
						name="url"
						value={form?.values?.url ?? ''}
						type="url"
						required
						placeholder={m.admin_placeholder_endpoint_url()}
					/>
				</Field>

				<Field label={m.admin_integrations_patterns()}>
					<Textarea
						data-testid="endpoint-patterns"
						name="patterns"
						value={form?.values?.patterns ?? ''}
						rows={3}
						required
						class="font-mono text-sm"
					/>
					<span class="text-sm text-ink-muted">{m.admin_integrations_patterns_hint()}</span>
				</Field>

				<EndpointFormError field={form?.field} messages={FORM_ERRORS} testId="endpoint-error" />

				<div class="flex flex-wrap items-center gap-2">
					<Button variant="primary" data-testid="endpoint-create">{m.admin_create()}</Button>
					<Button variant="ghost" href={listHref} data-testid="endpoint-cancel">
						{m.admin_cancel()}
					</Button>
				</div>
			</div>
		</Panel>
	</form>
{/if}

<ul class="divide-y divide-line rounded-xl border border-line bg-panel">
	{#each data.endpoints as endpoint (endpoint.id)}
		<EndpointRow
			{endpoint}
			href={localizePath(`/admin/settings/integrations/${endpoint.id}`, data.locale)}
			testId="endpoint-row"
		>
			{#snippet tag()}
				<!-- The host only: a receiver's URL can carry a secret. -->
				<span data-testid="endpoint-host" class="font-mono text-sm text-ink-muted">
					{endpoint.host}
				</span>
			{/snippet}
			<span class="font-mono">{endpoint.patterns.join(', ')}</span>
		</EndpointRow>
	{:else}
		<li>
			<EmptyState
				data-testid="integrations-empty"
				title={m.admin_endpoints_empty_title()}
				message={m.admin_endpoints_empty_message()}
			>
				{#if !creating}
					<Button variant="secondary" href="{listHref}?new" data-testid="integrations-empty-create">
						{m.admin_integrations_new()}
					</Button>
				{/if}
			</EmptyState>
		</li>
	{/each}
</ul>

<AuditSinkPanel status={data.auditSink} locale={data.locale} />
