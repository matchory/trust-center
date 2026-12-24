<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import TimeColumns from '#lib/components/charts/TimeColumns.svelte';
	import { bucketDays, bucketLabel } from '#lib/components/charts/time.ts';
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import { auditSubjectSentence } from '#lib/admin/audit-subject.ts';
	import { formatDateTime } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { actorTypeLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = PageData['events'][number];

	let copied: string | null = $state(null);

	let filtered = $derived(Object.values(data.filter).some(Boolean));
	let paged = $derived(page.url.searchParams.has('before') || page.url.searchParams.has('after'));

	let notes = $derived(
		[
			data.filter.tz && m.admin_audit_note_tz({ timezone: data.filter.tz }),
			data.filter.since &&
				m.admin_audit_note_since({
					time: `${new Intl.DateTimeFormat(data.locale, {
						dateStyle: 'medium',
						timeStyle: 'short',
						timeZone: data.filter.tz || 'UTC'
					}).format(new Date(data.filter.since))} ${data.filter.tz || 'UTC'}`
				}),
			data.filter.document &&
				m.admin_audit_note_document({ document: data.documentTitle ?? data.filter.document }),
			data.filter.tier && m.admin_audit_note_tier({ tier: data.filter.tier })
		].filter((note) => typeof note === 'string' && note !== '')
	);

	type Frequency = NonNullable<Awaited<PageData['frequency']>>;

	function showBucket(bucket: { start: string }, { unit, from, to }: Frequency) {
		const params = new URLSearchParams(page.url.search);
		const days = bucketDays(bucket.start, unit, { from, to });
		params.set('from', days.from);
		params.set('to', days.to);
		// The chart's buckets are UTC's.
		params.delete('tz');
		params.delete('before');
		params.delete('after');
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		return goto(`?${params}`, { reset: false });
	}

	async function copy(row: Row) {
		await navigator.clipboard.writeText(JSON.stringify(row, null, 2));
		copied = row.id;
	}
</script>

<PageHeader title={m.nav_audit()} description={m.admin_audit_intro()}>
	{#snippet actions()}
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

<form method="GET" data-testid="audit-filters" class="mb-4">
	<Panel>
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

			{#each ['tz', 'since', 'document', 'tier'] as const as key (key)}
				{#if data.filter[key]}<input type="hidden" name={key} value={data.filter[key]} />{/if}
			{/each}

			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_from()}</span>
				<Input type="date" name="from" data-testid="audit-filter-from" value={data.filter.from} />
			</label>

			<label class="flex flex-col gap-1">
				<span class="text-ink-muted">{m.admin_audit_to()}</span>
				<Input type="date" name="to" data-testid="audit-filter-to" value={data.filter.to} />
			</label>

			<Button data-testid="audit-filter-apply">
				{m.admin_audit_apply()}
			</Button>
			<a href={localizePath('/admin/audit', data.locale)} class="px-1 py-1 underline">
				{m.admin_audit_clear()}
			</a>
			{#if data.events.length > 0}
				<span class="text-sm text-ink-muted" data-testid="audit-export-cap">
					{m.admin_audit_export_cap({ count: data.exportCap })}
				</span>
			{/if}
		</div>
		{#if notes.length > 0}
			<ul class="mt-3 grid gap-1 text-sm text-ink-muted" data-testid="audit-filter-notes">
				{#each notes as note (note)}<li>{note}</li>{/each}
			</ul>
		{/if}
	</Panel>
</form>

{#await data.frequency then frequency}
	{@const total = frequency?.buckets.reduce((sum, bucket) => sum + bucket.count, 0) ?? 0}
	{#if frequency && total > 0}
		{@const named = (date: Date) =>
			bucketLabel(
				date.toISOString(),
				frequency.unit === 'hour' ? 'hour' : 'day',
				data.locale,
				'full'
			)}
		{@const range = m.admin_audit_frequency_range({
			from: named(frequency.from),
			to: named(frequency.to)
		})}
		<!-- The filter knows days only, so an hour has nothing to narrow to. -->
		{@const picks = frequency.unit !== 'hour'}
		<div class="mb-4">
			<Panel
				title={m.admin_audit_frequency_title()}
				count={total}
				description={picks ? `${range} ${m.admin_audit_frequency_pick()}` : range}
			>
				<TimeColumns
					rows={frequency.buckets}
					series={[{ key: 'count', label: m.admin_audit_frequency_events(), tone: 'accent' }]}
					unit={frequency.unit}
					locale={data.locale}
					label={m.admin_audit_frequency_title()}
					onpick={picks ? (bucket) => showBucket(bucket, frequency) : null}
					data-testid="audit-frequency"
				/>
			</Panel>
		</div>
	{/if}
{:catch}
	<!-- Logged by the server; the log below stands without its chart. -->
{/await}

{#snippet atCell(row: Row)}
	<span class="whitespace-nowrap">{formatDateTime(row.at, data.locale)}</span>
{/snippet}

{#snippet actionCell(row: Row)}
	<AuditActionName action={row.action} data-testid="audit-action-{row.id}" />
{/snippet}

{#snippet actorCell(row: Row)}{actorTypeLabel(row.actorType)}{#if row.actorClientHost}
		<span class="text-ink-muted">
			({m.admin_audit_through_agent({ host: row.actorClientHost })})
		</span>{/if}{/snippet}

{#snippet subjectCell(row: Row)}
	{@const sentence = auditSubjectSentence(row, data.names)}
	<span class="block max-w-[46ch] truncate" title={sentence} data-testid="audit-subject-{row.id}">
		{sentence}
	</span>
{/snippet}

{#snippet ipCell(row: Row)}{row.ip ?? '—'}{/snippet}

{#snippet expanded(row: Row)}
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

	<p data-testid="audit-immutable-{row.id}" class="mt-3 text-sm text-ink-muted">
		{m.admin_audit_immutable()}
	</p>

	<Button size="sm" variant="ghost" data-testid="audit-copy-{row.id}" onclick={() => copy(row)}>
		{copied === row.id ? m.admin_audit_copied() : m.admin_audit_copy()}
	</Button>
{/snippet}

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

<!-- No `searchText`: the log is paginated on the server, so a search box would cover only this page. -->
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
