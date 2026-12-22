<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import {
		deliveryStatusLabel,
		endpointDisabledReason,
		endpointFormatLabel
	} from '#lib/admin/words.ts';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import AuditSinkPanel from './AuditSinkPanel.svelte';
	import EgressOffNotice from './EgressOffNotice.svelte';
	import EndpointFormError from './EndpointFormError.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let listHref = $derived(localizePath('/admin/settings/integrations', data.locale));
	// A refused create keeps its form open: the answer may come back at the
	// action's own address (without JavaScript), which has no `?new`.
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

				<Field label={m.admin_integrations_format()}>
					<Select data-testid="endpoint-format" name="format">
						{#each data.formats as format (format)}
							<option value={format} selected={form?.values?.format === format}>
								{endpointFormatLabel(format)}
							</option>
						{/each}
					</Select>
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

				<EndpointFormError field={form?.field} />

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
		<li class="grid gap-1 p-4" data-testid="endpoint-row-{endpoint.id}">
			<div class="flex flex-wrap items-center gap-3">
				<a
					href={localizePath(`/admin/settings/integrations/${endpoint.id}`, data.locale)}
					class="font-medium underline"
				>
					{endpoint.name}
				</a>
				<span class="rounded bg-panel-muted px-2 py-0.5 text-sm" data-testid="endpoint-format-name">
					{endpointFormatLabel(endpoint.format)}
				</span>
				<!-- The host and nothing else: a Teams Workflows URL carries its
				     shared secret in the query string (spec §11). -->
				<span data-testid="endpoint-host" class="font-mono text-sm text-ink-muted">
					{endpoint.host}
				</span>
				<Badge tone={endpoint.enabled ? 'ok' : 'warn'} data-testid="endpoint-status">
					{endpoint.enabled
						? m.admin_integrations_status_enabled()
						: m.admin_integrations_status_disabled()}
				</Badge>
			</div>

			<div class="flex flex-wrap gap-4 text-sm text-ink-muted">
				<!-- Only while enabled: a disabled endpoint is left out of fan-out, so
				     its count stops growing and would understate what is waiting. -->
				{#if endpoint.enabled}
					<span data-testid="endpoint-pending">
						{m.admin_integrations_pending({ count: endpoint.pendingDepth })}
					</span>
				{/if}
				<span>
					{m.admin_integrations_last_outcome()}:
					{#if endpoint.lastOutcome}
						{deliveryStatusLabel(endpoint.lastOutcome.status)}{endpoint.lastOutcome.statusCode !==
						null
							? ` (${endpoint.lastOutcome.statusCode})`
							: ''}
					{:else}
						{m.admin_integrations_never()}
					{/if}
				</span>
				<span class="font-mono">{endpoint.patterns.join(', ')}</span>
			</div>

			{#if !endpoint.enabled && endpoint.disabledReason}
				<p data-testid="endpoint-disabled-reason" class="text-sm text-danger">
					{endpointDisabledReason(endpoint.disabledReason)}
				</p>
			{/if}
		</li>
	{:else}
		<li>
			<EmptyState
				data-testid="integrations-empty"
				title={m.admin_endpoints_empty_title()}
				message={m.admin_endpoints_empty_message()}
			>
				{#if !creating}
					<!-- Secondary: the header's "New" is the screen's one filled button (A10). -->
					<Button variant="secondary" href="{listHref}?new" data-testid="integrations-empty-create">
						{m.admin_integrations_new()}
					</Button>
				{/if}
			</EmptyState>
		</li>
	{/each}
</ul>

<AuditSinkPanel status={data.auditSink} locale={data.locale} gapCheck={form?.gapCheck ?? null} />
