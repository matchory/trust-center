<script lang="ts">
	import { enhance } from '$app/forms';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import DescriptionList from '$lib/components/ui/DescriptionList.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const STATE_LABEL: Record<string, () => string> = {
		active: () => m.admin_grant_state_active(),
		expired: () => m.admin_grant_state_expired(),
		revoked: () => m.admin_grant_state_revoked(),
		pending_acceptance: () => m.admin_grant_state_pending_acceptance(),
		unaccepted: () => m.admin_grant_state_unaccepted()
	};

	const STATE_TONE: Record<string, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		active: 'ok',
		expired: 'neutral',
		revoked: 'danger',
		pending_acceptance: 'warn',
		unaccepted: 'warn'
	};

	const STATUS_TONE: Record<string, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		pending: 'warn',
		info_requested: 'warn',
		approved: 'ok',
		denied: 'danger'
	};
</script>

<PageHeader
	title={data.requester.email}
	description={`${data.requester.name} · ${data.requester.company} · ${m.admin_first_seen_at()} ${formatDate(data.requester.firstSeenAt, data.locale)}`}
	back={{ href: localizePath('/admin/requesters', data.locale), label: m.nav_requesters() }}
/>

<div class="mb-8">
	<DescriptionList>
		<dt>{m.admin_status()}</dt>
		<dd data-testid="requester-detail-state">
			<Badge tone={data.requester.purgedAt ? 'neutral' : 'ok'}>
				{data.requester.purgedAt ? m.admin_requester_purged() : m.admin_requester_active()}
			</Badge>
		</dd>
	</DescriptionList>
</div>

<h2 class="mb-2 text-lg font-semibold">{m.nav_requests()}</h2>
<ul class="mb-8 grid gap-1 text-sm" data-testid="requester-requests">
	{#each data.requester.requests as request (request.id)}
		<li>
			<a
				href={localizePath(`/admin/requests/${request.id}`, data.locale)}
				class="underline underline-offset-4">{formatDate(request.createdAt, data.locale)}</a
			>
			· <Badge tone={STATUS_TONE[request.status] ?? 'neutral'}>{request.status}</Badge>
			· <ScopeSummary tiers={request.tiers} documentCount={request.documentCount} />
		</li>
	{:else}
		<li class="text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>

<h2 class="mb-2 text-lg font-semibold">{m.nav_grants()}</h2>
<ul class="mb-8 grid gap-1 text-sm" data-testid="requester-grants">
	{#each data.requester.grants as grant (grant.id)}
		<li>
			{formatDate(grant.grantedAt, data.locale)} → {grant.expiresAt
				? formatDate(grant.expiresAt, data.locale)
				: '—'}
			· <ScopeSummary
				tiers={grant.tiers}
				groupIds={grant.groupIds}
				documentCount={grant.documentCount}
				groupNames={data.groupNames}
			/>
			{#if grant.state !== 'active'}
				· <Badge tone={STATE_TONE[grant.state] ?? 'neutral'}>
					{STATE_LABEL[grant.state]?.() ?? grant.state}
				</Badge>
			{/if}
		</li>
	{:else}
		<li class="text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>

<h2 class="mb-2 text-lg font-semibold">{m.admin_audit_log()}</h2>
<ul class="mb-10 grid gap-1 font-mono text-xs" data-testid="requester-events">
	{#each data.events as event (event.id)}
		<li>{formatDate(event.at, data.locale)} · {event.action}</li>
	{:else}
		<li class="font-sans text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>

{#if form?.failed}
	<p data-testid="purge-error" class="mb-4 max-w-prose text-sm text-danger">
		{m.admin_purge_already()}
	</p>
{/if}

{#if !data.requester.purgedAt}
	<div class="max-w-prose">
		<Panel>
			<form method="POST" action="?/purge" use:enhance>
				<h2 class="text-lg font-semibold">{m.admin_purge()}</h2>
				<p class="mt-1 mb-4 text-sm text-ink-muted">{m.admin_purge_intro()}</p>
				<Button
					variant="danger"
					data-testid="requester-purge"
					onclick={(event) => {
						if (!confirm(m.admin_purge_confirm())) event.preventDefault();
					}}
				>
					{m.admin_purge()}
				</Button>
			</form>
		</Panel>
	</div>
{/if}
