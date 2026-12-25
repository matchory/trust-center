<script lang="ts">
	import type { Snippet } from 'svelte';
	import { deliveryFailure } from '#lib/admin/failure-reasons.ts';
	import { deliveryStatusLabel, endpointDisabledReason } from '#lib/admin/words.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { EndpointState } from '#lib/server/egress/endpoints.ts';

	let {
		endpoint,
		href,
		testId,
		tag,
		children
	}: {
		endpoint: EndpointState;
		href: string;
		testId: string;
		tag: Snippet;
		children: Snippet;
	} = $props();
</script>

<li class="grid gap-1 p-4" data-testid="{testId}-{endpoint.id}">
	<div class="flex flex-wrap items-center gap-3">
		<a {href} class="font-medium underline">{endpoint.name}</a>
		{@render tag()}
		<Badge tone={endpoint.enabled ? 'ok' : 'warn'} data-testid="endpoint-status">
			{endpoint.enabled
				? m.admin_integrations_status_enabled()
				: m.admin_integrations_status_disabled()}
		</Badge>
	</div>

	<div class="flex flex-wrap gap-4 text-sm text-ink-muted">
		{#if endpoint.enabled}
			<span data-testid="endpoint-pending">
				{m.admin_integrations_pending({ count: endpoint.pendingDepth })}
			</span>
		{/if}
		<span>
			{m.admin_integrations_last_outcome()}:
			{#if endpoint.lastOutcome}
				{deliveryStatusLabel(endpoint.lastOutcome.status)}{endpoint.lastOutcome.statusCode !== null
					? ` (${endpoint.lastOutcome.statusCode})`
					: ''}
			{:else}
				{m.admin_integrations_never()}
			{/if}
		</span>
		{@render children()}
	</div>

	{#if endpoint.enabled && endpoint.lastOutcome?.reason}
		<p data-testid="endpoint-last-error" class="text-sm text-danger">
			{deliveryFailure(endpoint.lastOutcome.reason)}
		</p>
	{/if}
	{#if !endpoint.enabled && endpoint.disabledReason}
		<p data-testid="endpoint-disabled-reason" class="text-sm text-danger">
			{endpointDisabledReason(endpoint.disabledReason)}
		</p>
	{/if}
</li>
