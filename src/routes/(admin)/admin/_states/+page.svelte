<script lang="ts">
	import { Inbox } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import SegmentedFilter from '#lib/components/ui/SegmentedFilter.svelte';
	import StatCard from '#lib/components/ui/StatCard.svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import RequestStateBadge from '#lib/components/admin/RequestStateBadge.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import IdentityCell from '#lib/components/admin/IdentityCell.svelte';
	import RowMenu from '#lib/components/admin/RowMenu.svelte';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import { ACCESS_REQUEST_STATUSES } from '#lib/access-types.ts';
	import type { ScopeTier } from '#lib/access-types.ts';
	import { GRANT_DISPLAY_STATES } from '#lib/nda-types.ts';
	import type { AdminColumn } from '#lib/admin/table.ts';
	import { DOCUMENT_TIERS } from '#lib/content-types.ts';
	import AccessPill from '#lib/components/portal/AccessPill.svelte';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import Band from '#lib/components/portal/Band.svelte';
	import ChoiceCard from '#lib/components/portal/ChoiceCard.svelte';
	import PortalField from '#lib/components/portal/PortalField.svelte';
	import Register from '#lib/components/portal/Register.svelte';
	import StatusPill from '#lib/components/portal/StatusPill.svelte';
	import StepsPanel from '#lib/components/portal/StepsPanel.svelte';
	import { PORTAL_INPUT_CLASS } from '#lib/components/portal/styles.ts';

	// Plain English, not paraglide: this page is dev-only, and twenty
	// untranslated keys in both catalogs would be noise in the files an
	// operator's translator reads.

	// A10's empty-state row needs a populated table to demonstrate the
	// filtered-empty state against — `DataTable`'s `query` is private `$state`
	// with no prop to set it, so the reader types the non-matching query
	// themselves rather than the page forcing one.
	const demoRows = [
		{ id: '1', name: 'NDA template', kind: 'nda', updated: '2026-09-01', problem: null },
		{ id: '2', name: 'Security overview', kind: 'public', updated: '2026-08-14', problem: null },
		{
			id: '3',
			name: 'SOC 2 report',
			kind: 'request',
			updated: '2026-07-30',
			problem: 'The signed agreement this grant rests on expired on 30 July.'
		}
	];

	// `hideBelow` on the third column, and a `problem` on one row: both props are
	// otherwise unrendered anywhere in the app, so the measured claim in
	// `DataTable` about a colspan that counts hidden columns has nothing to be
	// checked against. Narrow the window past `md` and the row above this one
	// loses a cell while the problem row stays flush.
	const demoColumns: AdminColumn[] = [
		{ key: 'name', header: 'Name' },
		{ key: 'kind', header: 'Kind' },
		{ key: 'updated', header: 'Updated', hideBelow: 'md' }
	];

	const demoSegments = [
		{ value: 'all', label: 'All', count: 3, href: '#' },
		{ value: 'public', label: 'Public', count: 1, href: '#' },
		{ value: 'gated', label: 'Gated', count: 2, href: '#' }
	];

	const scopeTiers: ScopeTier[] = ['request'];

	const localeCompleteness: Record<string, { missing: number; total: number }> = {
		en: { missing: 0, total: 4 },
		de: { missing: 2, total: 4 },
		fr: { missing: 4, total: 4 }
	};

	/** The portal's column, which a portal page's `main` provides and this sheet does not. */
	const COLUMN = 'mx-auto w-full max-w-[1120px] px-8';
</script>

{#snippet group(label: string, note: string | null, body: import('svelte').Snippet)}
	<section class="grid gap-3 border-b border-line py-6 md:grid-cols-[7rem_1fr] md:gap-6">
		<p class="text-sm font-medium text-ink-muted">{label}</p>
		<div class="grid gap-3">
			{@render body()}
			{#if note}<p class="max-w-prose text-base text-ink-muted">{note}</p>{/if}
		</div>
	</section>
{/snippet}

<!-- No console page sets a title yet; this one does because axe reads the whole
     page when it checks the portal section below. -->
<svelte:head><title>States sheet</title></svelte:head>

<h1 class="text-2xl text-ink">States sheet</h1>
<p class="mb-4 text-base text-ink-muted">
	Every primitive, every variant, every state — rendered from the real components. Dev only.
</p>

{#snippet buttons()}
	<div class="flex flex-wrap items-center gap-3">
		<Button variant="primary">Primary</Button>
		<Button variant="secondary">Secondary</Button>
		<Button variant="danger">Danger</Button>
		<Button variant="ghost">Ghost</Button>
	</div>
	<div class="flex flex-wrap items-center gap-3">
		<Button variant="primary" disabled>Primary · disabled</Button>
		<Button variant="secondary" disabled>Secondary · disabled</Button>
	</div>
{/snippet}
{@render group(
	'Buttons',
	'Hover and press these — destructive is outlined until pressed, so it can never be hit by muscle memory aimed at a filled button. Only one filled button belongs on a page.',
	buttons
)}

{#snippet status()}
	<div class="flex flex-wrap items-center gap-2">
		{#each GRANT_DISPLAY_STATES as state (state)}
			<GrantStateBadge {state} />
		{/each}
	</div>
	<div class="flex flex-wrap items-center gap-2">
		{#each ACCESS_REQUEST_STATUSES as status (status)}
			<RequestStateBadge {status} decidedByStaffId="staff-1" />
		{/each}
		<!-- The two derived readings: a rule decided it, and it has aged. -->
		<RequestStateBadge status="approved" decidedByStaffId={null} />
		<RequestStateBadge status="pending" decidedByStaffId={null} waitingHours={52} />
	</div>
	<div class="flex flex-wrap items-center gap-2">
		<ContentStateBadge state="draft" />
		<ContentStateBadge state="published" />
		<ContentStateBadge state="untranslated" />
	</div>
{/snippet}
{@render group(
	'Status',
	'Every non-neutral badge carries a glyph, because these screens get printed into audit packs in monochrome and because amber and red converge under deuteranopia. Active and Pending take a dot instead: they are the highest-frequency states, and a dot reads as “a light is on” rather than as an assertion.',
	status
)}

{#snippet fields()}
	<div class="grid gap-3 sm:grid-cols-2">
		<Field label="Default" hint="A domain or a slug">
			<Input placeholder="acme.example" />
		</Field>
		<Field label="Invalid" hint="Marked, without a message of its own">
			<Input invalid value="not a domain" />
		</Field>
		<Field label="Disabled" hint="Read-only in this state">
			<Input disabled value="acme.example" />
		</Field>
		<Field label="Mono" hint="Dates, slugs, hex and priorities are compared, not read">
			<Input mono value="2026-09-08T14:32:07Z" />
		</Field>
	</div>
	<Field label="With an error" error="Not a valid domain">
		<Input invalid value="acme" />
	</Field>
{/snippet}
{@render group('Fields', 'Dates, slugs, hex and priorities are compared, not read.', fields)}

{#snippet notices()}
	<Notice tone="info" title="Informational">
		A neutral fact worth surfacing, nothing to act on.
	</Notice>
	<Notice tone="warn" title="Needs attention" action={{ href: '#', label: 'Open' }}>
		Something is drifting and a person should look, with a way straight there.
	</Notice>
	<Notice tone="danger" title="Blocked">
		Something is actively wrong and stops the flow it sits in.
	</Notice>
{/snippet}
{@render group('Notices', null, notices)}

{#snippet emptyStates()}
	<div class="grid gap-6 md:grid-cols-2">
		<div class="rounded-md border border-line bg-panel">
			<EmptyState
				icon={Inbox}
				title="Nothing here yet"
				message="No requests have come in for this scope."
			>
				<Button variant="secondary" size="sm">Invite a requester</Button>
			</EmptyState>
		</div>
		<div class="grid gap-2">
			<DataTable
				rows={demoRows}
				columns={demoColumns}
				testIdPrefix="states-demo"
				segments={demoSegments}
				activeSegment="all"
				hasProblem={(row) => row.problem !== null}
				searchText={(row) => row.name}
			>
				{#snippet cell(row, key)}
					{#if key === 'name'}{row.name}
					{:else if key === 'kind'}{row.kind}
					{:else if key === 'updated'}{row.updated}{/if}
				{/snippet}

				{#snippet problem(row)}
					<span class="text-danger">{row.problem}</span>
				{/snippet}
			</DataTable>
			<p class="text-sm text-ink-muted">
				Type a query that matches nothing (e.g. “zzz”) into the search box above to see the
				filtered-empty state.
			</p>
		</div>
	</div>
{/snippet}
{@render group(
	'Empty states',
	'Keeping the header says the columns still exist and the list is not broken.',
	emptyStates
)}

{#snippet filters()}
	<SegmentedFilter
		segments={[
			{ value: 'pending', label: 'Pending', count: 5, href: '#' },
			{ value: 'approved', label: 'Approved', count: 12, href: '#' },
			{ value: 'denied', label: 'Denied', count: 2, href: '#' }
		]}
		active="pending"
	/>
	<ScopeSummary tiers={scopeTiers} documentCount={3} change={{ href: '#' }} />
	<LocaleTabs
		locales={['en', 'de', 'fr']}
		initial="en"
		completeness={(locale) => localeCompleteness[locale] ?? { missing: 0, total: 0 }}
	>
		{#snippet children(locale)}
			<p class="text-sm text-ink-muted">Pane for {locale}.</p>
		{/snippet}
	</LocaleTabs>
{/snippet}
{@render group('Filters', null, filters)}

{#snippet statCards()}
	<div class="grid gap-3 sm:grid-cols-4">
		<StatCard label="Documents" value={42} tone="neutral" />
		<StatCard label="Active grants" value={18} tone="accent" detail="+3 this week" />
		<StatCard label="Waiting on you" value={4} tone="warn" detail="oldest: 3 days" />
		<StatCard label="Blocked" value={1} tone="danger" detail="expired NDA" />
	</div>
{/snippet}
{@render group('Stat cards', null, statCards)}

{#snippet typeScale()}
	<div class="grid gap-2">
		<p class="text-xs text-ink">The quick brown fox — text-xs, 10px, weight 500</p>
		<p class="text-sm text-ink">The quick brown fox — text-sm, 12.5px, weight 500</p>
		<p class="text-base text-ink">The quick brown fox — text-base, 13.5px, inherited weight</p>
		<p class="text-lg text-ink">The quick brown fox — text-lg, 14.5px, weight 600</p>
		<p class="text-2xl text-ink">The quick brown fox — text-2xl, 28px, weight 600</p>
		<p class="font-mono text-sm text-ink">2026-09-08T14:32:07Z · admin.grant.revoked</p>
	</div>
{/snippet}
{@render group('Type scale', null, typeScale)}

{#snippet people()}
	<div class="flex flex-wrap items-center gap-6">
		<Avatar email="j.moreau@acme.example" size="sm" />
		<Avatar name="Ölçer Ünal" />
		<IdentityCell
			primary="j.moreau@acme.example"
			secondary="Acme Industrie SA · Procurement"
			href="#people"
		/>
		<IdentityCell primary="admin0@example.test" avatar={false} />
		<RowMenu testId="states-row-menu">
			<a href="#people">Open</a>
			<button type="button">Revoke</button>
		</RowMenu>
	</div>
{/snippet}
{@render group(
	'People and row actions',
	'The avatar is decorative; the text beside it is the name. The menu opens without JavaScript.',
	people
)}

<!-- The portal's primitives under the portal's own shell, so they render in the
     portal's face, scale and corner style rather than the console's. Sample
     content from the reference figures, in plain English like the rest of the
     sheet. -->
<section data-testid="states-portal" class="grid gap-6 border-b border-line py-6">
	<h2 class="text-sm font-medium text-ink-muted">Portal</h2>
	<!-- `overflow-hidden` bounds the tinted band, whose tint a real portal page
	     paints past the band's box to the window's edges. -->
	<div class="portal-shell grid gap-8 overflow-hidden bg-panel py-8 text-ink">
		<div class="mx-auto grid w-full max-w-[1120px] gap-8 px-8">
			<div class="grid gap-3">
				<h3 class="p-group">Access and status pills</h3>
				<div class="flex flex-wrap items-center gap-2">
					{#each DOCUMENT_TIERS as tier (tier)}<AccessPill {tier} />{/each}
				</div>
				<div class="flex flex-wrap items-center gap-2">
					{#each DOCUMENT_TIERS as tier (tier)}<AccessPill {tier} where="request" />{/each}
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<StatusPill tone="ok">Current</StatusPill>
					<StatusPill tone="warn">Expires soon</StatusPill>
					<StatusPill tone="danger">Expired</StatusPill>
					<StatusPill tone="neutral">Waiting for your NDA</StatusPill>
				</div>
			</div>

			<div class="grid gap-3">
				<h3 class="p-group">Action links</h3>
				<div class="flex flex-wrap items-center gap-4">
					<ActionLink href="#" variant="action">Request access</ActionLink>
					<ActionLink href="#" variant="outline">Download the public pack</ActionLink>
					<ActionLink href="#" variant="text">How restricted documents work</ActionLink>
				</div>
			</div>
		</div>

		<!-- A band takes the column it is placed in; here that is its own. -->
		<Band tinted labelledby="states-portal-documents" class={COLUMN}>
			<div class="grid gap-6">
				<h3 id="states-portal-documents" class="p-section">Documents, in a tinted band</h3>
				<Register
					caption="Documents"
					columns={[
						{ key: 'document', label: 'Document' },
						{ key: 'access', label: 'Access' },
						{ key: 'updated', label: 'Updated' },
						{ key: 'action', label: 'Action', hidden: true, align: 'end' }
					]}
				>
					<tr>
						<td>
							<span class="block font-medium">ISO/IEC 27001 certificate</span>
							<span class="p-small text-ink-muted">Proof of certification, including scope.</span>
						</td>
						<td><AccessPill tier="public" /></td>
						<td class="whitespace-nowrap text-ink-muted">14 Mar 2026</td>
						<td class="text-right whitespace-nowrap">
							<ActionLink href="#" variant="text">Download PDF</ActionLink>
						</td>
					</tr>
					<tr>
						<td>
							<span class="block font-medium">Penetration test summary 2026</span>
							<span class="p-small text-ink-muted">Findings and remediation status.</span>
						</td>
						<td><AccessPill tier="request" /></td>
						<td class="whitespace-nowrap text-ink-muted">21 Oct 2026</td>
						<td></td>
					</tr>
					<tr>
						<td>
							<span class="block font-medium">Business continuity plan</span>
							<span class="p-small text-ink-muted">
								Recovery objectives and the last restore test.
							</span>
						</td>
						<td><AccessPill tier="nda" /></td>
						<td class="whitespace-nowrap text-ink-muted">9 Jul 2026</td>
						<td></td>
					</tr>
				</Register>
			</div>
		</Band>

		<Band labelledby="states-portal-request" class={COLUMN}>
			<div class="grid gap-8 md:grid-cols-[minmax(0,1fr)_360px]">
				<div class="grid content-start gap-6">
					<h3 id="states-portal-request" class="p-section">An untinted band</h3>
					<div class="grid gap-2">
						<ChoiceCard
							name="documentIds"
							value="pentest"
							checked
							data-testid="states-choice-pentest"
							title="Penetration test summary 2026"
							description="Findings and remediation status from the independent test."
						>
							<AccessPill tier="request" where="request" />
						</ChoiceCard>
						<ChoiceCard
							name="documentIds"
							value="everything"
							title="Everything available to my company"
							description="We will share all restricted documents you qualify for."
						/>
					</div>
					<PortalField label="Work email" hint="Use your company address.">
						{#snippet children({ id, describedBy, invalid })}
							<input
								{id}
								type="email"
								aria-describedby={describedBy}
								aria-invalid={invalid || undefined}
								value="j.moreau@acme.example"
								class={PORTAL_INPUT_CLASS}
							/>
						{/snippet}
					</PortalField>
					<PortalField label="Company" error="Tell us which company you are asking for.">
						{#snippet children({ id, describedBy, invalid })}
							<input
								{id}
								aria-describedby={describedBy}
								aria-invalid={invalid || undefined}
								class={PORTAL_INPUT_CLASS}
							/>
						{/snippet}
					</PortalField>
					<PortalField
						label="What is this for?"
						optional
						hint="A sentence here usually gets you a faster answer."
					>
						{#snippet children({ id, describedBy, invalid })}
							<textarea
								{id}
								rows="3"
								aria-describedby={describedBy}
								aria-invalid={invalid || undefined}
								placeholder="For example: annual supplier security review, due 15 December."
								class={PORTAL_INPUT_CLASS}></textarea>
						{/snippet}
					</PortalField>
				</div>
				<div class="content-start">
					<StepsPanel
						title="What happens next"
						steps={[
							{ title: 'You sent the form', detail: 'Done.', state: 'done' },
							{
								title: 'You confirm your email',
								detail: 'The link works for 30 minutes.',
								state: 'current'
							},
							{
								title: 'We review your request',
								detail: 'Usually within one working day.',
								state: 'later'
							}
						]}
					/>
				</div>
			</div>
		</Band>
	</div>
</section>
