<script lang="ts">
	import { page } from '$app/state';
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDateTime } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		entries,
		subject
	}: {
		entries: { id: string; at: Date; action: string; sentence: string }[];
		subject: { type: string; id: string };
	} = $props();

	const locale = $derived(page.data.locale);
</script>

<Panel title={m.admin_document_history()}>
	<ul class="grid gap-3 text-sm" data-testid="history">
		{#each entries as entry (entry.id)}
			<li class="grid gap-0.5">
				<span class="wrap-anywhere">{entry.sentence}</span>
				<span class="flex flex-wrap gap-x-3 text-xs text-ink-muted">
					<span>{formatDateTime(entry.at, locale)}</span>
					<AuditActionName action={entry.action} />
				</span>
			</li>
		{:else}
			<li class="text-ink-muted">{m.admin_no_entries()}</li>
		{/each}
	</ul>
	{#if page.data.staff?.role === 'admin'}
		<a
			href="{localizePath(
				'/admin/audit',
				locale
			)}?subjectType={subject.type}&subjectId={subject.id}"
			data-testid="history-all"
			class="mt-3 inline-block text-sm text-accent underline underline-offset-4"
		>
			{m.admin_history_all()}
		</a>
	{/if}
</Panel>
