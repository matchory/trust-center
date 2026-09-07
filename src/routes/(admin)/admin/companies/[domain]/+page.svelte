<script lang="ts">
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import DescriptionList from '$lib/components/ui/DescriptionList.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<PageHeader title={data.detail.domain} description={m.admin_company_title()} />

<div class="grid gap-4 md:grid-cols-2">
	<Panel title={m.admin_company_requesters()}>
		{#if data.detail.requesters.length === 0}
			<EmptyState message={m.admin_company_empty()} />
		{:else}
			<DescriptionList>
				{#each data.detail.requesters as person (person.id)}
					<dt>
						<a
							href={localizePath(`/admin/requesters/${person.id}`, data.locale)}
							class="underline underline-offset-4"
						>
							{person.name}
						</a>
					</dt>
					<dd>{person.email} · {formatDate(person.firstSeenAt, data.locale)}</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>

	<Panel title={m.admin_company_grants()}>
		{#if data.detail.grants.length === 0}
			<EmptyState message={m.admin_company_empty()} />
		{:else}
			<DescriptionList>
				{#each data.detail.grants as grant (grant.id)}
					<dt>{formatDate(grant.grantedAt, data.locale)}</dt>
					<dd>
						{grant.expiresAt ? formatDate(grant.expiresAt, data.locale) : '—'}
						{#if grant.revokedAt}
							<Badge tone="danger">{m.admin_grant_state_revoked()}</Badge>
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
				{#each data.detail.downloads as download (`${download.slug}-${download.at.toISOString()}`)}
					<dt>{download.slug}</dt>
					<dd>
						{formatDate(download.at, data.locale)}
						{#if download.version !== null}
							· {m.documents_version({ version: download.version })}
						{/if}
					</dd>
				{/each}
			</DescriptionList>
		{/if}
	</Panel>
</div>

{#if data.canGenerateReport}
	<div class="mt-8 max-w-prose">
		<Panel>
			<h2 class="text-lg font-semibold">{m.admin_company_report()}</h2>
			<p class="mt-1 mb-4 text-sm text-ink-muted">{m.admin_company_report_hint()}</p>
			<Button
				href={localizePath(`/admin/companies/${data.detail.domain}/report`, data.locale)}
				data-testid="company-report"
			>
				{m.admin_company_report()}
			</Button>
		</Panel>
	</div>
{/if}
