<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import GrantStateBadge from '#lib/components/admin/GrantStateBadge.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { formatDateTime, formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<PageHeader title={data.detail.domain} />

<div class="grid gap-4 md:grid-cols-2 [&>*]:min-w-0">
	<Panel title={m.admin_company_requesters()}>
		{#if data.detail.requesters.length === 0}
			<EmptyState message={m.admin_company_empty()} />
		{:else}
			<ul class="grid gap-3">
				{#each data.detail.requesters as person (person.id)}
					<li class="grid gap-0.5 text-sm">
						<!-- Requester pages are admin only. -->
						{#if data.staff.role === 'admin'}
							<a
								href={localizePath(`/admin/requesters/${person.id}`, data.locale)}
								class="justify-self-start text-base font-medium underline underline-offset-4"
							>
								{person.name}
							</a>
						{:else}
							<span class="text-base font-medium">{person.name}</span>
						{/if}
						<span class="wrap-anywhere">{person.email}</span>
						<span class="text-ink-muted">
							{m.admin_first_seen_at()}
							{formatDay(person.firstSeenAt, data.locale)}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</Panel>

	<Panel title={m.admin_company_grants()}>
		{#if data.detail.grants.length === 0}
			<EmptyState message={m.admin_company_empty()} />
		{:else}
			<DescriptionList>
				{#each data.detail.grants as grant (grant.id)}
					<dt>{formatDay(grant.grantedAt, data.locale)}</dt>
					<dd>
						<GrantStateBadge state={grant.state} />
						{#if grant.expiresAt}
							<span class="ml-2 text-sm text-ink-muted">
								{m.admin_expires_at()}
								{formatDay(grant.expiresAt, data.locale)}
							</span>
						{/if}
					</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>

	<Panel title={m.admin_company_downloads()}>
		{#if data.detail.downloads.length === 0}
			<EmptyState message={m.admin_company_empty()} />
		{:else}
			<DescriptionList>
				<!-- Keyed on the requester too: `at` truncates to milliseconds, so two
				     people at one company downloading one document in the same
				     millisecond produced a duplicate key, which Svelte 5 throws on.
				     On the document's id, not its name: two documents may share a
				     title, and "Download all" records every file at one `at`.
				     The time is the whole point of this panel (spec §4: which
				     documents, and *when*), so it is rendered to the second — two
				     downloads on one day must not read as one. -->
				{#each data.detail.downloads as download (`${download.requesterId}-${download.documentId}-${download.at.toISOString()}`)}
					<dt>{download.slug}</dt>
					<dd>
						{download.requesterName}, {formatDateTime(
							download.at,
							data.locale
						)}{#if download.version !== null},
							{m.documents_version({ version: download.version })}
						{/if}
					</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>
</div>

{#if data.canGenerateReport}
	<div class="mt-6 max-w-2xl">
		<Panel title={m.admin_company_report()} description={m.admin_company_report_hint()}>
			<Button
				href={localizePath(`/admin/companies/${data.detail.domain}/report`, data.locale)}
				data-testid="company-report"
			>
				{m.admin_company_report()}
			</Button>
		</Panel>
	</div>
{/if}
