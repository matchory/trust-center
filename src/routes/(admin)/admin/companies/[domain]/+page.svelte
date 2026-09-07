<script lang="ts">
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import DescriptionList from '$lib/components/ui/DescriptionList.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { formatDate, formatDateTime } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// The same labels and tones the grants list and the requester page use — a
	// grant's state must not read differently depending on which admin screen
	// you are looking at.
	const STATE_LABEL: Record<string, () => string> = {
		active: () => m.admin_grant_state_active(),
		expired: () => m.admin_grant_state_expired(),
		revoked: () => m.admin_grant_state_revoked(),
		pending_acceptance: () => m.admin_grant_state_pending_acceptance(),
		unaccepted: () => m.admin_grant_state_unaccepted()
	};

	const STATE_TONE: Record<string, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		active: 'ok',
		expired: 'neutral',
		revoked: 'danger',
		pending_acceptance: 'warn',
		unaccepted: 'warn'
	};
</script>

<PageHeader title={data.detail.domain} />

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
						<Badge tone={STATE_TONE[grant.state] ?? 'neutral'}>
							{STATE_LABEL[grant.state]?.() ?? grant.state}
						</Badge>
						{#if grant.expiresAt}
							· {formatDate(grant.expiresAt, data.locale)}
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
				     The time is the whole point of this panel (spec §4: which
				     documents, and *when*), so it is rendered to the second — two
				     downloads on one day must not read as one. -->
				{#each data.detail.downloads as download (`${download.requesterId}-${download.slug}-${download.at.toISOString()}`)}
					<dt>{download.slug}</dt>
					<dd>
						{download.requesterName} · {formatDateTime(download.at, data.locale)}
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
