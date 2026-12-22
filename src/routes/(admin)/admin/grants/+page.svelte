<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { EXPIRING_WINDOW_DAYS, GRANT_SEGMENTS } from '#lib/admin-types.ts';
	import { formatDay } from '#lib/format.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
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
	<!-- A9 sheds Firma and Erteilt below md "into the detail view", and this is
	     the link to it (spec §7.4). -->
	<IdentityCell
		primary={row.email}
		secondary={row.name}
		name={row.name}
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

<!-- A4 pairs the date with what an operator actually reads off it: "10 Oct
     2026" and "33 d" beside it, as two pieces rather than joined by a dot. A date alone makes every row an arithmetic problem, and the
     column exists to answer which grant needs dealing with first.
     The remaining count is tinted once inside `EXPIRING_WINDOW_DAYS` — the same
     window the "Expiring soon" pill and the Overview's tile use, so the row, the
     pill and the tile cannot disagree about what "soon" means. -->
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
			<!-- The time it ended, under the badge. No reason: none is recorded, and
			     none is invented here (spec §9.3, amended in phase 4). -->
			<span data-testid="grant-revoked-{row.id}" class="text-sm text-ink-muted">
				{m.admin_grant_revoked_on({ date: formatDay(row.revokedAt, data.locale) })}
			</span>
		{/if}
	</div>
{/snippet}

<!-- The invitation lives here rather than by the request queue: an invitation
     produces a grant and no request, so this list is where an operator who
     wants to hand out access without being asked looks for it. -->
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

<!-- Only while no grant exists at all: an empty segment of a list with grants
     elsewhere keeps its pills (DataTable's `empty`). -->
{#snippet emptyState()}
	<EmptyState
		data-testid="grants-empty"
		title={m.admin_grants_empty_title()}
		message={m.admin_grants_empty_message()}
	>
		<!-- Secondary: the header's "Invite" is the screen's one filled button (A10). -->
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
		// Until the grant has ended, begun or not: revoking an expired one changes
		// nothing a download path reads, and offering it suggests otherwise, while
		// one still waiting ends no other way when its documents never come back
		// (`postponeUnaskedDeadlines`). Behind A4's
		// `…` with Open, so ending somebody's access is never one stray click
		// from a row's badge; red in the menu for the same reason.
		...(!grantHasEnded(row.displayState)
			? [
					{
						label: m.admin_revoke(),
						action: '?/revoke',
						fields: { grantId: row.id },
						tone: 'danger' as const,
						confirm: row.expiresAt
							? m.admin_grant_revoke_confirm({ email: row.email })
							: m.admin_grant_revoke_waiting_confirm({ email: row.email }),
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
		// A9: "the columns Firma and Erteilt move into the detail view" (spec
		// §7.4). CSS rather than TanStack column visibility, so a no-JS narrow
		// viewport sheds them too (spec §5.1) — and since phase 4 there is a
		// detail view for them to move into.
		//
		// `lg`, not `md`, corrected in phase 6 against A9 itself: the figure's
		// caption says "Unter 1024 px … wandern in die Detailansicht", and 1024
		// is `lg`. It is also the breakpoint the shell already reflows at, so at
		// `md` these two columns survived 256px past the sidebar becoming a
		// strip — A9 draws one frame in which both happen at once, and at 900px
		// the build drew the strip with the columns still in the table.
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
			// `lg` for the same reason as `company` above — the pair sheds together.
			hideBelow: 'lg',
			cell: grantedAtCell,
			sortValue: (row) => row.grantedAt.getTime()
		},
		{
			key: 'expiresAt',
			header: m.admin_expires_at(),
			hideBelow: 'md',
			cell: expiresAtCell,
			// Nulls last under either direction: an inert grant has no end date,
			// and an operator sorting by expiry is looking for the next one to
			// deal with.
			sortValue: (row) => row.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER
		},
		{ key: 'state', header: m.admin_status(), cell: stateCell }
	]}
>
	{#snippet problem(row)}
		<!-- §5.3's full-width sub-row. A4: *a problem that stops a grant working
		     gets its own full-width row directly under the grant it belongs to —
		     never a red sentence squeezed into a cell.* -->
		{#each row.blocked as blocked (blocked.slug)}
			<!-- A4 and A9 both put an action on the right of this row — the only
			     one that leads anywhere useful, since the repair is a version on
			     the agreement and not anything on this screen. Admin only. -->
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
				{m.admin_grant_blocked({
					name: nameOf(blocked.names, data.locale, data.defaultLocale) ?? blocked.slug,
					locales:
						blocked.locales.length > 0
							? ` (${m.admin_agreement_blocked_locales({ locales: blocked.locales.map((locale) => languageName(locale, data.locale)).join(', ') })})`
							: ''
				})}
			</Notice>
		{/each}
	{/snippet}
</DataTable>
