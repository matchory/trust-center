<script lang="ts">
	import { enhance } from '$app/forms';
	import DataTable from '$lib/components/admin/DataTable.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let columns = $derived([
		{ key: 'name', header: m.admin_token_name() },
		{ key: 'capabilities', header: m.admin_token_capabilities() },
		{ key: 'status', header: m.admin_status() },
		{ key: 'created', header: m.admin_token_created() },
		{ key: 'lastUsed', header: m.admin_token_last_used() },
		{ key: 'revoke', header: '' }
	]);

	const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
</script>

<div class="mb-6 flex flex-wrap items-center gap-3">
	<div>
		<h1 class="text-2xl font-semibold">{m.nav_tokens()}</h1>
		<p class="mt-1 max-w-2xl text-sm text-neutral-600">{m.admin_tokens_intro()}</p>
	</div>
	<a
		href={localizePath('/admin/tokens/new', data.locale)}
		data-testid="token-new"
		class="ml-auto rounded bg-neutral-900 px-3 py-1.5 text-sm text-white">{m.admin_new()}</a
	>
</div>

{#if data.tokens.length === 0}
	<p data-testid="tokens-empty" class="rounded border bg-white p-4 text-sm text-neutral-600">
		{m.admin_tokens_empty()}
	</p>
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
				<span class="font-mono text-xs">{row.capabilities.join(', ')}</span>
			{:else if key === 'status'}
				<!-- Revoked outranks expired: a revoked token stays revoked once its
				     expiry passes, and showing the expiry would suggest it lapsed on
				     its own rather than being taken away. -->
				{#if row.revokedAt}
					<span data-testid="token-state-{row.id}">{m.admin_grant_state_revoked()}</span>
				{:else if row.expiresAt && row.expiresAt.getTime() <= Date.now()}
					<span data-testid="token-state-{row.id}">{m.admin_grant_state_expired()}</span>
				{:else}
					<span data-testid="token-state-{row.id}">
						{m.admin_token_state_active()}{row.expiresAt
							? ` · ${day(row.expiresAt)}`
							: ` · ${m.admin_token_no_expiry()}`}
					</span>
				{/if}
			{:else if key === 'created'}{day(row.createdAt)}
			{:else if key === 'lastUsed'}
				<!-- Coarsened to five minutes by the writer (spec §3.5), so this is
				     "was it used", not an access log. -->
				{day(row.lastUsedAt) ?? m.admin_token_never_used()}
			{:else if key === 'revoke'}
				{#if !row.revokedAt}
					<form method="POST" action="?/revoke" use:enhance>
						<input type="hidden" name="id" value={row.id} />
						<button data-testid="token-revoke-{row.id}" class="rounded border px-2 py-1 text-xs"
							>{m.admin_revoke()}</button
						>
					</form>
				{/if}
			{/if}
		{/snippet}
	</DataTable>
{/if}
