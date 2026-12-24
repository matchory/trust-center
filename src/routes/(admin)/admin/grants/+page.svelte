<script lang="ts">
	import { blockedAgreementSentence } from '#lib/admin/agreements.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { EXPIRING_WINDOW_DAYS, GRANT_SEGMENTS } from '#lib/admin-types.ts';
	import { grantHolder, revokeQuestion } from '#lib/admin/grant-holder.ts';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { grantHasEnded } from '#lib/nda-types.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = PageData['grants'][number];

	const SEGMENT_LABEL = {
		active: m.admin_grants_active,
		expiring: m.admin_grants_expiring,
		ended: m.admin_grants_ended,
		all: m.admin_grants_all
	};
</script>

{#snippet requesterCell(row: Row)}
	{@const holder = grantHolder(row)}
	<IdentityCell
		primary={holder.title}
		secondary={row.name ? holder.address : null}
		name={row.name}
		email={holder.address}
		href={localizePath(`/admin/grants/${row.id}`, data.locale)}
	/>
{/snippet}

{#snippet companyCell(row: Row)}<span class="wrap-anywhere">{row.company}</span>{/snippet}

{#snippet scopeCell(row: Row)}
	<ScopeSummary
		tiers={row.tiers}
		groupIds={row.groupIds}
		documentCount={row.documentCount}
		groupNames={data.groupNames}
	/>
{/snippet}

{#snippet grantedAtCell(row: Row)}{formatDay(row.grantedAt, data.locale)}{/snippet}

{#snippet expiresAtCell(row: Row)}
	{#if row.expiresAt}
		{@const remaining = Math.ceil((row.expiresAt.getTime() - Date.now()) / 86_400_000)}
		{formatDay(row.expiresAt, data.locale)}
		{#if remaining >= 0}
			<span class="ml-2 {remaining <= EXPIRING_WINDOW_DAYS ? 'text-warn' : 'text-ink-muted'}">
				{m.admin_grant_days_left({ days: remaining })}
			</span>
		{/if}
	{:else}
		—
	{/if}
{/snippet}

{#snippet stateCell(row: Row)}
	<div class="flex items-center gap-3">
		<GrantStateBadge state={row.displayState} data-testid="grant-state-{row.id}" />
		{#if row.revokedAt}
			<span data-testid="grant-revoked-{row.id}" class="text-sm text-ink-muted">
				{m.admin_grant_revoked_on({ date: formatDay(row.revokedAt, data.locale) })}
			</span>
		{/if}
	</div>
{/snippet}

<PageHeader title={m.nav_grants()}>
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

{#snippet emptyState()}
	<EmptyState
		data-testid="grants-empty"
		title={m.admin_grants_empty_title()}
		message={m.admin_grants_empty_message()}
	>
		<Button
			variant="secondary"
			href={localizePath('/admin/grants/new', data.locale)}
			data-testid="grants-empty-create"
		>
			{m.admin_grants_empty_action()}
		</Button>
	</EmptyState>
{/snippet}

<DataTable
	rows={data.grants}
	testIdPrefix="grant"
	empty={data.counts.all === 0 ? emptyState : null}
	searchText={(row) =>
		[grantHolder(row).title, grantHolder(row).address, row.company, row.displayState].join(' ')}
	segments={GRANT_SEGMENTS.map((value) => ({
		value,
		label: SEGMENT_LABEL[value](),
		count: data.counts[value],
		href: `${localizePath('/admin/grants', data.locale)}?segment=${value}`
	}))}
	activeSegment={data.segment}
	rowClass={(row) => (row.revokedAt ? 'line-through decoration-1' : '')}
	hasProblem={(row) => row.blocked.length > 0}
	actions={(row) => [
		{
			label: m.admin_row_open(),
			href: localizePath(`/admin/grants/${row.id}`, data.locale),
			testId: `grant-open-${row.id}`,
			context: grantHolder(row).address ?? grantHolder(row).title
		},
		...(!grantHasEnded(row.displayState)
			? [
					{
						label: m.admin_revoke(),
						action: `?/revoke&segment=${data.segment}`,
						fields: { grantId: row.id },
						tone: 'danger' as const,
						confirm: revokeQuestion(row),
						testId: `grant-revoke-${row.id}`,
						context: grantHolder(row).address ?? grantHolder(row).title
					}
				]
			: [])
	]}
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => grantHolder(row).title
		},
		{
			key: 'company',
			header: m.admin_company(),
			hideBelow: 'lg',
			cell: companyCell,
			sortValue: (row) => row.company
		},
		{ key: 'scope', header: m.admin_scope(), hideBelow: 'md', cell: scopeCell },
		{
			key: 'grantedAt',
			header: m.admin_granted_at(),
			hideBelow: 'lg',
			cell: grantedAtCell,
			sortValue: (row) => row.grantedAt.getTime()
		},
		{
			key: 'expiresAt',
			header: m.admin_expires_at(),
			hideBelow: 'md',
			cell: expiresAtCell,
			sortValue: (row) => row.expiresAt?.getTime()
		},
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
>
	{#snippet problem(row)}
		{#each row.blocked as blocked (blocked.slug)}
			<Notice
				tone="danger"
				title={row.displayState === 'blocked'
					? m.admin_grant_state_blocked()
					: m.admin_grant_partly_blocked()}
				action={data.staff.role === 'admin'
					? {
							href: localizePath(`/admin/agreements/${blocked.id}`, data.locale),
							label: m.admin_grant_open_agreement()
						}
					: null}
				data-testid="grant-blocked-{row.id}"
			>
				{blockedAgreementSentence(blocked, data.locale, data.defaultLocale)}
			</Notice>
		{/each}
	{/snippet}
</DataTable>
