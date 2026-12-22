<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { EXPIRING_WINDOW_DAYS, GRANT_SEGMENTS } from '#lib/admin-types.ts';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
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
	<IdentityCell
		primary={row.email}
		secondary={row.name}
		name={row.name}
		href={localizePath(`/admin/grants/${row.id}`, data.locale)}
	/>
{/snippet}

{#snippet companyCell(row: Row)}{row.company}{/snippet}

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
			<span class={remaining <= EXPIRING_WINDOW_DAYS ? 'text-warn' : 'text-ink-muted'}>
				· {m.admin_grant_days_left({ days: remaining })}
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

<DataTable
	rows={data.grants}
	testIdPrefix="grant"
	searchText={(row) => [row.email, row.name, row.company, row.displayState].join(' ')}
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
			context: row.email
		},
		...(row.state === 'active'
			? [
					{
						label: m.admin_revoke(),
						action: '?/revoke',
						fields: { grantId: row.id },
						tone: 'danger' as const,
						testId: `grant-revoke-${row.id}`,
						context: row.email
					}
				]
			: [])
	]}
	columns={[
		{
			key: 'requester',
			header: m.admin_requester(),
			cell: requesterCell,
			sortValue: (row) => row.email
		},
		{
			key: 'company',
			header: m.admin_company(),
			hideBelow: 'lg',
			cell: companyCell,
			sortValue: (row) => row.company
		},
		{ key: 'scope', header: m.admin_scope(), cell: scopeCell },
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
			cell: expiresAtCell,
			sortValue: (row) => row.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER
		},
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
>
	{#snippet problem(row)}
		{#each row.blocked as blocked (blocked.slug)}
			<Notice
				tone="danger"
				title={m.admin_grant_state_blocked()}
				action={data.staff.role === 'admin'
					? {
							href: localizePath(`/admin/agreements/${blocked.id}`, data.locale),
							label: m.admin_grant_open_agreement()
						}
					: null}
				data-testid="grant-blocked-{row.id}"
			>
				{m.admin_grant_blocked({
					name: nameOf(blocked.names, data.locale, data.defaultLocale) ?? blocked.slug,
					locales:
						blocked.locales.length > 0
							? ` (${m.admin_agreement_blocked_locales({ locales: blocked.locales.join(', ') })})`
							: ''
				})}
			</Notice>
		{/each}
	{/snippet}
</DataTable>
