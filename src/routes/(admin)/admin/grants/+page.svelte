<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '$lib/components/ui/Button.svelte';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import GrantStateBadge from '$lib/components/admin/GrantStateBadge.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '$lib/components/admin/ScopeSummary.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'requester', header: m.admin_requester() },
		// A9: "the columns Firma and Erteilt move into the detail view" (spec
		// §7.4). CSS rather than TanStack column visibility, so a no-JS narrow
		// viewport sheds them too (spec §5.1).
		{ key: 'company', header: m.admin_company(), hideBelow: 'md' as const },
		{ key: 'scope', header: m.admin_scope() },
		{ key: 'grantedAt', header: m.admin_granted_at(), hideBelow: 'md' as const },
		{ key: 'expiresAt', header: m.admin_expires_at() },
		{ key: 'state', header: m.admin_status() }
	]);
</script>

<!-- The invitation lives here rather than by the request queue: an invitation
     produces a grant and no request, so this list is where an operator who
     wants to hand out access without being asked looks for it. -->
<PageHeader title={m.nav_grants()} description={m.admin_grants_intro()}>
	{#snippet actions()}
		<Button
			variant="primary"
			href={localizePath('/admin/grants/new', data.locale)}
			data-testid="grant-invite"
		>
			{m.admin_invite()}
		</Button>
	{/snippet}
</PageHeader>

<DataTable
	rows={data.grants}
	{columns}
	testIdPrefix="grant"
	searchText={(row) => [row.email, row.name, row.company, row.state].join(' ')}
>
	{#snippet cell(row, key)}
		{#if key === 'requester'}
			<span class="font-medium">{row.email}</span>
			<span class="ml-2 text-sm text-ink-muted">{row.name}</span>
		{:else if key === 'company'}{row.company}
		{:else if key === 'scope'}
			<ScopeSummary
				tiers={row.tiers}
				groupIds={row.groupIds}
				documentCount={row.documentCount}
				groupNames={data.groupNames}
			/>
		{:else if key === 'grantedAt'}{formatDate(row.grantedAt, data.locale)}
		{:else if key === 'expiresAt'}{row.expiresAt ? formatDate(row.expiresAt, data.locale) : '—'}
		{:else if key === 'state'}
			<div class="flex items-center gap-3">
				<GrantStateBadge state={row.state} data-testid="grant-state-{row.id}" />
				<!-- §5.2: an inert grant whose agreement has stopped being
				     renderable would otherwise fail silently — the requester waits
				     on a page that cannot render while the deadline runs. -->
				{#each row.blocked as blocked (blocked.slug)}
					<span data-testid="grant-blocked-{row.id}" class="text-sm text-danger">
						{m.admin_grant_blocked({
							name: blocked.names[data.locale] ?? blocked.slug,
							locales:
								blocked.locales.length > 0
									? ` (${m.admin_agreement_blocked_locales({ locales: blocked.locales.join(', ') })})`
									: ''
						})}
					</span>
				{/each}
				<!-- Only an active grant: revoking an expired one changes nothing a
				     download path reads, and offering it suggests otherwise. -->
				{#if row.state === 'active'}
					<form method="POST" action="?/revoke" use:enhance>
						<input type="hidden" name="grantId" value={row.id} />
						<Button variant="secondary" size="sm" data-testid="grant-revoke-{row.id}">
							{m.admin_revoke()}
						</Button>
					</form>
				{/if}
			</div>
		{/if}
	{/snippet}
</DataTable>
