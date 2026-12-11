<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { formatDate } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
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
				class="underline underline-offset-4"
			>
				{formatDate(request.createdAt, data.locale)}
			</a>
			· <RequestStateBadge
				status={request.status}
				decidedByStaffId={request.decidedByStaffId}
				waitingHours={(Date.now() - request.createdAt.getTime()) / 3_600_000}
			/>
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
				· <GrantStateBadge state={grant.state} />
			{/if}
		</li>
	{:else}
		<li class="text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>

<h2 class="mb-2 text-lg font-semibold">{m.admin_audit_log()}</h2>
<ul class="mb-10 grid gap-2 text-sm" data-testid="requester-events">
	{#each data.events as event (event.id)}
		<li class="grid gap-0.5">
			<span>{event.sentence}</span>
			<span class="text-ink-muted">
				{formatDate(event.at, data.locale)} · <AuditActionName action={event.action} />
			</span>
		</li>
	{:else}
		<li class="text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>

{#if form?.field}
	<p data-testid="purge-error" class="mb-4 max-w-prose text-sm text-danger">
		{m.admin_purge_already()}
	</p>
{/if}

{#if !data.requester.purgedAt}
	<div class="max-w-prose">
		<Panel>
			<form method="POST" action="?/purge" use:enhance={guardSubmit}>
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
