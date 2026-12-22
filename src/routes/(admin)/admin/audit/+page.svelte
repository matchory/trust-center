<script lang="ts">
	import { page } from '$app/state';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import { auditSubjectSentence } from '#lib/admin/audit-subject.ts';
	import { formatDateTime } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { actorTypeLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	// The row type comes from the load through `$types`, never from
	// `#lib/server/**`: a component may not import a server module.
	type Row = PageData['events'][number];

	// Which row's button last said "Copied" — an id rather than a boolean,
	// because there are a hundred buttons and one piece of state.
	let copied: string | null = $state(null);

	let filtered = $derived(Object.values(data.filter).some(Boolean));
	let paged = $derived(page.url.searchParams.has('before') || page.url.searchParams.has('after'));

	async function copy(row: Row) {
		// The whole record, as JSON, because A5's line is about *this record*
		// rather than about its meta blob — an auditor pasting into a ticket
		// needs the seq and the actor with it.
		await navigator.clipboard.writeText(JSON.stringify(row, null, 2));
		copied = row.id;
	}
</script>

<PageHeader title={m.nav_audit()} description={m.admin_audit_intro()}>
	{#snippet actions()}
		<!-- A5 puts the export in the page header, not in the filter bar: it is an
		     action on the page, and the bar is the filter's own row.
		     Current query string, not just the filter fields: what downloads must
		     match what is on screen, `before` or `after` cursor included. -->
		<!-- Not offered when the export would be empty: it is what is on screen. -->
		{#if data.events.length > 0}
			<Button
				href={`${localizePath('/admin/audit/export', data.locale)}${page.url.search}`}
				size="sm"
				variant="secondary"
				data-testid="audit-export"
			>
				{m.admin_audit_export()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<!-- GET, so a filtered view is a URL an auditor can be pointed at. Omitting
     `before` and `after` is deliberate: changing the filter starts paging over. -->
<form method="GET" data-testid="audit-filters" class="mb-4">
	<Panel>
		<!-- One item's history, reached from its editor. Kept through a change of
		     the other filters; "clear" drops it with them. -->
		{#if data.filter.subjectId}
			<input type="hidden" name="subjectType" value={data.filter.subjectType} />
			<input type="hidden" name="subjectId" value={data.filter.subjectId} />
			<p class="mb-3 text-sm text-ink-muted" data-testid="audit-filter-subject">
				{m.admin_audit_filter_subject()}
			</p>
		{/if}
		<div class="flex flex-wrap items-end gap-3 text-sm">
			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_action()}</span>
				<Input name="action" data-testid="audit-filter-action" value={data.filter.action} />
			</label>

			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_actor()}</span>
				<Select name="actorType" data-testid="audit-filter-actor">
					<option value="">{m.admin_audit_actor_any()}</option>
					{#each data.actorTypes as actorType (actorType)}
						<option value={actorType} selected={data.filter.actorType === actorType}>
							{actorTypeLabel(actorType)}
						</option>
					{/each}
				</Select>
			</label>

			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_from()}</span>
				<Input type="date" name="from" data-testid="audit-filter-from" value={data.filter.from} />
			</label>

			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_to()}</span>
				<Input type="date" name="to" data-testid="audit-filter-to" value={data.filter.to} />
			</label>

			<!-- The fields' own size, so the row lines up: `sm` was 6px short of them. -->
			<Button data-testid="audit-filter-apply">
				{m.admin_audit_apply()}
			</Button>
			<a href={localizePath('/admin/audit', data.locale)} class="px-1 py-1 underline">
				{m.admin_audit_clear()}
			</a>
			<!-- Stated unconditionally rather than only past the cap: a downloaded
			     file carries no "there is more" affordance, so a truncated export
			     must never look identical to a complete one. It stays beside the
			     filter the export inherits, while the button itself sits in the
			     page header (A5). -->
			{#if data.events.length > 0}
				<span class="text-sm text-ink-muted" data-testid="audit-export-cap">
					{m.admin_audit_export_cap({ count: data.exportCap })}
				</span>
			{/if}
		</div>
	</Panel>
</form>

{#snippet atCell(row: Row)}
	<span class="whitespace-nowrap">{formatDateTime(row.at, data.locale)}</span>
{/snippet}

{#snippet actionCell(row: Row)}
	<AuditActionName action={row.action} data-testid="audit-action-{row.id}" />
{/snippet}

<!-- A5 renders the actor as the word alone — `staff`, `rule`, `requester`,
     `system`. The id was a second line of raw uuid under every row, which is
     half of what stops these rows reaching §9.4's 32px; it stays in the copied
     record, so nothing that could be looked up is lost. -->
<!-- An agent's host follows the person it acted for (operations spec §Audit
     attribution): the host is the client's metadata document's, the one name
     a client cannot choose for itself. -->
{#snippet actorCell(row: Row)}{actorTypeLabel(row.actorType)}{#if row.actorClientHost}
		<span class="text-ink-muted">
			({m.admin_audit_through_agent({ host: row.actorClientHost })})
		</span>{/if}{/snippet}

<!-- A5 draws the subject as a **sentence** — `l.reiter revoked
     s.oyelaran@zollern.example` — where the build drew a subject type over a raw
     uuid. That uuid was the other half of what kept these rows off §9.4's 32px
     (A5-4 took the actor's out in phase 6); this takes the last of it, and the
     `density` prop phase 5 applied starts producing the height it always
     specified. `#lib/admin/audit-subject.ts` carries the reasoning, including
     why an erased requester reads as a word rather than as a blanked address.

     Truncated rather than wrapped, and both halves are load-bearing. A wrapped
     cell is exactly the 32px failure this fixes; an untruncated one is wider
     than the column and pushes A5's SOURCE off the end of the table, which the
     first capture of this screen showed. The `title` carries the full sentence
     for a pointer, and the whole record is a Copy JSON away — which is A5's own
     line about what this screen is for. -->
{#snippet subjectCell(row: Row)}
	{@const sentence = auditSubjectSentence(row, data.names)}
	<span class="block max-w-[46ch] truncate" title={sentence} data-testid="audit-subject-{row.id}">
		{sentence}
	</span>
{/snippet}

{#snippet ipCell(row: Row)}{row.ip ?? '—'}{/snippet}

<!-- A5 puts the disclosure at the **left** of the row and opens the whole row,
     rather than in a trailing DETAILS column — `DataTable`'s `expand` snippet,
     which is this. The chevron and the sub-row are the table's; what is inside
     the sub-row is this page's. -->
{#snippet expanded(row: Row)}
	<!-- `text-sm`, not `text-xs`: under the retuned ladder `xs` is a 10px
	     micro-label, and everything in here is content — the meta JSON, the
	     user agent, the request id. -->
	<dl class="space-y-2 text-sm">
		<div>
			<dt class="text-ink-muted">{m.admin_audit_meta()}</dt>
			<dd>
				<pre class="mt-1 overflow-x-auto rounded bg-panel-muted p-2">{row.meta
						? JSON.stringify(row.meta, null, 2)
						: '—'}</pre>
			</dd>
		</div>
		<div>
			<dt class="text-ink-muted">{m.admin_audit_ua()}</dt>
			<dd class="wrap-anywhere">{row.ua ?? '—'}</dd>
		</div>
		{#if row.actorClientHost}
			<p class="text-ink-muted">{m.admin_audit_agent_transport()}</p>
		{/if}
		<div>
			<dt class="text-ink-muted">{m.admin_audit_request_id()}</dt>
			<dd class="wrap-anywhere">{row.requestId ?? '—'}</dd>
		</div>
	</dl>

	<!-- A5: *this record is immutable, copying it is the only action
	     available.* The sentence is not decoration — it is why there is no
	     edit control here, and drizzle/0003 and 0004 are what make it true. -->
	<p data-testid="audit-immutable-{row.id}" class="mt-3 text-sm text-ink-muted">
		{m.admin_audit_immutable()}
	</p>

	<!-- The page's only JavaScript. With none, the `<pre>` above is still
	     selectable text, which is why this is a button beside the record
	     rather than a replacement for showing it. -->
	<Button size="sm" variant="ghost" data-testid="audit-copy-{row.id}" onclick={() => copy(row)}>
		{copied === row.id ? m.admin_audit_copied() : m.admin_audit_copy()}
	</Button>
{/snippet}

<!-- **No `searchText`, and that is A5.** Its filter bar is one row and there is
     no second box, which is also the honest shape: this log is server-filtered
     and keyset-paginated, so a client-side box narrows the hundred rows in the
     payload while looking like it searches 1,204 events. The filter above is the
     search, and it is in the URL. -->
<!-- A filter that leaves nothing says so rather than claiming the log is new.
     A cursor past either end with no filter is neither: the table's own "nothing
     in this view" says it, so no state is passed for it. -->
{#snippet emptyState()}
	{#if filtered}
		<EmptyState
			data-testid="audit-no-matches"
			title={m.admin_audit_no_matches_title()}
			message={m.admin_audit_no_matches_message()}
		/>
	{:else}
		<EmptyState
			data-testid="audit-empty"
			title={m.admin_audit_empty_title()}
			message={m.admin_audit_empty_message()}
		/>
	{/if}
{/snippet}

<DataTable
	rows={data.events}
	testIdPrefix="audit"
	empty={filtered || !paged ? emptyState : null}
	density="dense"
	expand={expanded}
	columns={[
		{ key: 'at', header: m.admin_audit_time(), cell: atCell, sortValue: (row) => row.at.getTime() },
		{
			key: 'action',
			header: m.admin_audit_action(),
			cell: actionCell,
			sortValue: (row) => row.action
		},
		{
			key: 'actor',
			header: m.admin_audit_actor(),
			cell: actorCell,
			sortValue: (row) => row.actorType
		},
		{ key: 'subject', header: m.admin_audit_subject(), cell: subjectCell },
		{ key: 'ip', header: m.admin_audit_ip(), hideBelow: 'md', cell: ipCell }
	]}
/>

{#if data.newer || data.older}
	<div class="mt-4 flex gap-2">
		{#if data.newer}
			<Button href={data.newer} size="sm" data-testid="audit-newer">
				{m.admin_audit_newer()}
			</Button>
		{/if}
		{#if data.older}
			<Button href={data.older} size="sm" data-testid="audit-older">
				{m.admin_audit_older()}
			</Button>
		{/if}
	</div>
{/if}
