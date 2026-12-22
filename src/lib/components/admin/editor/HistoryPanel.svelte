<script lang="ts">
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { formatDateTime } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The item's recent audit events as the ledger's sentences, with the
	 * permanent action name beside the date (spec "Names, never keys": the
	 * sentence is the reading, the name is the identifier).
	 *
	 * The entry's shape is written out rather than imported: a component may not
	 * import `#lib/server/**`, where `HistoryEntry` lives.
	 */
	let {
		entries,
		allHref,
		locale
	}: {
		entries: { id: string; at: Date; action: string; sentence: string }[];
		/**
		 * The audit log, filtered to this item; null where the viewer may not open
		 * the log (it is admin only), since a link there would only answer 403.
		 */
		allHref: string | null;
		locale: string;
	} = $props();
</script>

<Panel title={m.admin_document_history()}>
	<ul class="grid gap-3 text-sm" data-testid="history">
		{#each entries as entry (entry.id)}
			<li class="grid gap-0.5">
				<span class="wrap-anywhere">{entry.sentence}</span>
				<!-- Two pieces side by side, not joined by a middle dot (no dots in
				     labels, the owner's ruling). -->
				<span class="flex flex-wrap gap-x-3 text-xs text-ink-muted">
					<span>{formatDateTime(entry.at, locale)}</span>
					<AuditActionName action={entry.action} />
				</span>
			</li>
		{:else}
			<li class="text-ink-muted">{m.admin_no_entries()}</li>
		{/each}
	</ul>
	{#if allHref}
		<a
			href={allHref}
			data-testid="history-all"
			class="mt-3 inline-block text-sm text-accent underline underline-offset-4"
		>
			{m.admin_history_all()}
		</a>
	{/if}
</Panel>
