<script lang="ts">
	import { channelKindLabel } from '#lib/admin/words.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import CopyButton from '#lib/components/admin/CopyButton.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_chat_account()} description={m.admin_chat_account_intro()} />

{#if form?.link}
	<div class="mb-6 max-w-prose">
		<Notice
			tone="warn"
			title={m.admin_chat_account_code_title({ minutes: form.link.minutes })}
			data-testid="chat-code"
		>
			<div class="grid gap-2">
				<p>{m.admin_chat_account_code_warning()}</p>
				<code
					data-testid="chat-code-value"
					class="block rounded bg-panel-muted p-2 font-mono text-lg"
				>
					{form.link.code}
				</code>
				<div class="flex items-center gap-3">
					<CopyButton text={form.link.code} data-testid="chat-code-copy" />
					<a
						href={localizePath('/admin/chat-account', data.locale)}
						data-sveltekit-reload
						data-testid="chat-code-done"
						class="underline underline-offset-4"
					>
						{m.admin_token_done()}
					</a>
				</div>
			</div>
		</Notice>
	</div>
{/if}

<div class="grid max-w-2xl gap-6">
	<Panel title={m.admin_chat_account_connected()}>
		<ul class="grid gap-3 text-sm">
			{#each data.accounts as account (account.id)}
				<li
					data-testid="chat-account-{account.kind}"
					class="flex flex-wrap items-center gap-x-4 gap-y-1"
				>
					<span class="font-medium">{channelKindLabel(account.kind)}</span>
					<span class="text-ink-muted">
						{m.admin_chat_account_since({ date: formatDay(account.createdAt, data.locale) })}
					</span>
					<code class="text-ink-muted wrap-anywhere">{account.userId}</code>
					<div class="ml-auto">
						<ConfirmAction
							action="?/unlink"
							size="sm"
							testId="chat-unlink-{account.kind}"
							label={m.admin_chat_account_unlink()}
							sentence={m.admin_chat_account_unlink_confirm()}
						>
							{#snippet fields()}
								<input type="hidden" name="id" value={account.id} />
							{/snippet}
						</ConfirmAction>
					</div>
				</li>
			{:else}
				<li data-testid="chat-accounts-empty" class="text-ink-muted">
					{m.admin_chat_account_none()}
				</li>
			{/each}
		</ul>
	</Panel>

	{#if data.available}
		<Panel title={m.admin_chat_account_connect()} description={m.admin_chat_account_steps()}>
			<form method="POST" action="?/code">
				<Button variant="primary" data-testid="chat-code-create">
					{m.admin_chat_account_code_create()}
				</Button>
			</form>
		</Panel>
	{:else}
		<p data-testid="chat-account-off" class="text-sm text-ink-muted">
			{m.admin_chat_account_off()}
		</p>
	{/if}
</div>
