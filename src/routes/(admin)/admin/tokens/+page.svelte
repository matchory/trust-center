<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// From the load through `$types`, never from `#lib/server/**`.
	type Row = PageData['tokens'][number];

	const day = (value: Date | null) => (value ? formatDay(value, data.locale) : null);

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

	// Whether the secret has been copied this visit. A boolean, not an id: the
	// reveal is one block and there is only ever one of it.
	let copied = $state(false);

	async function copySecret(token: string) {
		await navigator.clipboard.writeText(token);
		copied = true;
	}
</script>

<PageHeader title={m.nav_tokens()} description={m.admin_tokens_intro()}>
	{#snippet actions()}
		<Button
			href={localizePath('/admin/tokens/new', data.locale)}
			variant="primary"
			data-testid="token-new"
		>
			{m.admin_token_new()}
		</Button>
	{/snippet}
</PageHeader>

{#if form?.token}
	<!-- A block, not a modal (A8, kept as written): a modal would be the only
	     path to the secret, and closing it by accident would lose it. Above the
	     table because the token it belongs to is the row that just appeared.
	     Renders only on the `?/mint` POST response — see `mint` in
	     `+page.server.ts` for why that is the only place the secret exists. -->
	<div class="mb-6 max-w-prose">
		<Notice tone="warn" title={m.admin_token_value()} data-testid="token-created">
			<div class="grid gap-2">
				<p>{m.admin_token_shown_once()}</p>
				<code
					data-testid="token-value"
					class="block rounded bg-panel-muted p-2 font-mono break-all"
				>
					{form.token}
				</code>
				<div class="flex items-center gap-3">
					<!-- A8 pairs the field with a Copy button, and this is the one place
					     in the console where not copying loses something unrecoverable.
					     The same shape as A5's Copy JSON: the page's only JavaScript,
					     beside the value rather than instead of it, so with none the
					     `<code>` above is still selectable text. -->
					<Button
						size="sm"
						variant="secondary"
						data-testid="token-copy"
						onclick={() => copySecret(form!.token!)}
					>
						{copied ? m.admin_token_copied() : m.admin_token_copy()}
					</Button>

					<!-- Hand-rolled rather than `Notice`'s `action` prop, which renders
					     right-aligned and takes no `data-testid`: `token-done` is one of
					     the three ids §10 freezes on this block. -->
					<a
						href={localizePath('/admin/tokens', data.locale)}
						data-testid="token-done"
						class="underline underline-offset-4"
					>
						{m.admin_token_done()}
					</a>
				</div>
			</div>
		</Notice>
	</div>
{/if}

{#snippet nameCell(row: Row)}
	<span data-testid="token-name-{row.id}">{row.name}</span>
{/snippet}

<!-- A8's PREFIX column. Mono because it is an identifier, and truncated the way
     the token itself is never shown: this is the public half, so the ellipsis is
     about the column's width rather than about secrecy. -->
{#snippet prefixCell(row: Row)}<span class="mono text-ink-muted">tc_{row.lookup}…</span>{/snippet}

{#snippet capabilitiesCell(row: Row)}
	<span class="font-mono text-sm">{row.capabilities.join(', ')}</span>
{/snippet}

{#snippet labelsCell(row: Row)}
	<span class="font-mono text-sm">{row.labels.join(', ') || '—'}</span>
{/snippet}

{#snippet statusCell(row: Row)}
	<Badge tone={statusTone(row)} data-testid="token-state-{row.id}">
		{statusLabel(row)}
	</Badge>
{/snippet}

{#snippet createdCell(row: Row)}{day(row.createdAt)}{/snippet}

{#snippet lastUsedCell(row: Row)}
	<!-- Coarsened to five minutes by the writer (spec §3.5), so this is
	     "was it used", not an access log. -->
	{day(row.lastUsedAt) ?? m.admin_token_never_used()}
{/snippet}

{#snippet revokeCell(row: Row)}
	{#if !row.revokedAt}
		<form method="POST" action="?/revoke" use:enhance={guardSubmit}>
			<input type="hidden" name="id" value={row.id} />
			<Button size="sm" data-testid="token-revoke-{row.id}">{m.admin_revoke()}</Button>
		</form>
	{/if}
{/snippet}

{#if data.tokens.length === 0}
	<div data-testid="tokens-empty" class="rounded-md border border-line bg-panel">
		<EmptyState message={m.admin_tokens_empty()} />
	</div>
{:else}
	<DataTable
		rows={data.tokens}
		testIdPrefix="token"
		searchText={(row) => [row.name, row.capabilities.join(' ')].join(' ')}
		columns={[
			{ key: 'name', header: m.admin_token_name(), cell: nameCell, sortValue: (row) => row.name },
			{
				key: 'prefix',
				header: m.admin_token_prefix(),
				hideBelow: 'lg',
				cell: prefixCell,
				sortValue: (row) => row.lookup
			},
			{ key: 'capabilities', header: m.admin_token_capabilities(), cell: capabilitiesCell },
			{ key: 'labels', header: m.admin_token_labels(), hideBelow: 'md', cell: labelsCell },
			{ key: 'status', header: m.admin_status(), cell: statusCell },
			{
				key: 'created',
				header: m.admin_token_created(),
				hideBelow: 'md',
				cell: createdCell,
				sortValue: (row) => row.createdAt.getTime()
			},
			{
				key: 'lastUsed',
				header: m.admin_token_last_used(),
				cell: lastUsedCell,
				// Never-used last under either direction: a token nobody has called
				// is not the oldest, it is unknown, and an operator sorting this
				// column is looking for the one that has gone quiet.
				sortValue: (row) => row.lastUsedAt?.getTime() ?? 0
			},
			{ key: 'revoke', header: '', cell: revokeCell }
		]}
	/>
{/if}
