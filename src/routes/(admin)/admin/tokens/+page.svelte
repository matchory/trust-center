<script lang="ts">
	import { enhance } from '$app/forms';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'name', header: m.admin_token_name() },
		{ key: 'capabilities', header: m.admin_token_capabilities() },
		{ key: 'labels', header: m.admin_token_labels() },
		{ key: 'status', header: m.admin_status() },
		{ key: 'created', header: m.admin_token_created() },
		{ key: 'lastUsed', header: m.admin_token_last_used() },
		{ key: 'revoke', header: '' }
	]);

	const day = (value: Date | null) => (value ? formatDate(value, data.locale) : null);

	// Revoked outranks expired: a revoked token stays revoked once its expiry
	// passes, and showing the expiry would suggest it lapsed on its own rather
	// than being taken away.
	function statusTone(row: {
		revokedAt: Date | null;
		expiresAt: Date | null;
	}): 'ok' | 'danger' | 'neutral' {
		if (row.revokedAt) return 'danger';
		if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return 'neutral';
		return 'ok';
	}

	function statusLabel(row: { revokedAt: Date | null; expiresAt: Date | null }): string {
		if (row.revokedAt) return m.admin_grant_state_revoked();
		if (row.expiresAt && row.expiresAt.getTime() <= Date.now())
			return m.admin_grant_state_expired();

		const until = row.expiresAt ? day(row.expiresAt) : m.admin_token_no_expiry();
		return `${m.admin_token_state_active()} · ${until}`;
	}
</script>

<PageHeader title={m.nav_tokens()} description={m.admin_tokens_intro()}>
	{#snippet actions()}
		<Button
			href={localizePath('/admin/tokens/new', data.locale)}
			variant="primary"
			data-testid="token-new"
		>
			{m.admin_new()}
		</Button>
	{/snippet}
</PageHeader>

{#if data.tokens.length === 0}
	<div data-testid="tokens-empty" class="rounded-md border border-line bg-panel">
		<EmptyState message={m.admin_tokens_empty()} />
	</div>
{:else}
	<DataTable
		rows={data.tokens}
		{columns}
		testIdPrefix="token"
		searchText={(row) => [row.name, row.capabilities.join(' ')].join(' ')}
	>
		{#snippet cell(row, key)}
			{#if key === 'name'}
				<span data-testid="token-name-{row.id}">{row.name}</span>
			{:else if key === 'capabilities'}
				<span class="font-mono text-sm">{row.capabilities.join(', ')}</span>
			{:else if key === 'labels'}
				<span class="font-mono text-sm">{row.labels.join(', ') || '—'}</span>
			{:else if key === 'status'}
				<Badge tone={statusTone(row)} data-testid="token-state-{row.id}">
					{statusLabel(row)}
				</Badge>
			{:else if key === 'created'}{day(row.createdAt)}
			{:else if key === 'lastUsed'}
				<!-- Coarsened to five minutes by the writer (spec §3.5), so this is
				     "was it used", not an access log. -->
				{day(row.lastUsedAt) ?? m.admin_token_never_used()}
			{:else if key === 'revoke'}
				{#if !row.revokedAt}
					<form method="POST" action="?/revoke" use:enhance>
						<input type="hidden" name="id" value={row.id} />
						<Button size="sm" data-testid="token-revoke-{row.id}">{m.admin_revoke()}</Button>
					</form>
				{/if}
			{/if}
		{/snippet}
	</DataTable>
{/if}
