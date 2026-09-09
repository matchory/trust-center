<script lang="ts">
	import { page } from '$app/state';
	import Button from '$lib/components/ui/Button.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import { formatDateTime } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'at', header: m.admin_audit_time() },
		{ key: 'action', header: m.admin_audit_action() },
		{ key: 'actor', header: m.admin_audit_actor() },
		{ key: 'subject', header: m.admin_audit_subject() },
		{ key: 'ip', header: m.admin_audit_ip() },
		{ key: 'details', header: m.admin_audit_details() }
	]);
</script>

<PageHeader title={m.nav_audit()} description={m.admin_audit_intro()} />

<!-- GET, so a filtered view is a URL an auditor can be pointed at. Omitting
     `before` is deliberate: changing the filter starts paging over. -->
<form method="GET" data-testid="audit-filters" class="mb-4">
	<Panel>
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
						<option value={actorType} selected={data.filter.actorType === actorType}
							>{actorType}</option
						>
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

			<Button size="sm" data-testid="audit-filter-apply">
				{m.admin_audit_apply()}
			</Button>
			<a href={localizePath('/admin/audit', data.locale)} class="px-1 py-1 underline"
				>{m.admin_audit_clear()}</a
			>
			<!-- Current query string, not just the filter fields: what downloads
			     must match what is on screen, `before` cursor included. -->
			<Button
				href={`${localizePath('/admin/audit/export', data.locale)}${page.url.search}`}
				size="sm"
				variant="ghost"
				data-testid="audit-export"
			>
				{m.admin_audit_export()}
			</Button>
			<!-- Stated unconditionally rather than only past the cap: a downloaded
			     file carries no "there is more" affordance, so a truncated export
			     must never look identical to a complete one. -->
			<span class="text-sm text-ink-muted" data-testid="audit-export-cap">
				{m.admin_audit_export_cap({ count: data.exportCap })}
			</span>
		</div>
	</Panel>
</form>

<DataTable
	rows={data.events}
	{columns}
	testIdPrefix="audit"
	searchText={(row) =>
		[row.action, row.actorType, row.actorId, row.subjectType, row.subjectId, row.ip]
			.filter(Boolean)
			.join(' ')}
>
	{#snippet cell(row, key)}
		{#if key === 'at'}<span class="whitespace-nowrap">{formatDateTime(row.at, data.locale)}</span>
		{:else if key === 'action'}<span data-testid="audit-action-{row.id}" class="font-medium"
				>{row.action}</span
			>
		{:else if key === 'actor'}
			<span>{row.actorType}</span>
			{#if row.actorId}<span class="ml-1 block text-sm text-ink-muted">{row.actorId}</span>{/if}
		{:else if key === 'subject'}
			{#if row.subjectType}
				<span>{row.subjectType}</span>
				{#if row.subjectId}<span class="ml-1 block text-sm text-ink-muted">{row.subjectId}</span
					>{/if}
			{:else}—{/if}
		{:else if key === 'ip'}{row.ip ?? '—'}
		{:else if key === 'details'}
			<details data-testid="audit-details-{row.id}">
				<summary class="cursor-pointer text-ink-muted">{m.admin_audit_details()}</summary>
				<!-- `text-sm`, not `text-xs`: under the retuned ladder `xs` is a 10px
				     micro-label, and everything under this `<summary>` is content — the
				     meta JSON, the user agent, the request id. `DescriptionList` scopes
				     `text-xs` to `[&>dt]` for exactly this reason; these terms are not
				     uppercase micro-labels, so the whole list reads at `sm`. -->
				<dl class="mt-2 space-y-2 text-sm">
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
						<dd class="break-all">{row.ua ?? '—'}</dd>
					</div>
					<div>
						<dt class="text-ink-muted">{m.admin_audit_request_id()}</dt>
						<dd class="break-all">{row.requestId ?? '—'}</dd>
					</div>
				</dl>
			</details>
		{/if}
	{/snippet}
</DataTable>

{#if data.older}
	<Button href={data.older} size="sm" data-testid="audit-older" class="mt-4">
		{m.admin_audit_older()}
	</Button>
{/if}
