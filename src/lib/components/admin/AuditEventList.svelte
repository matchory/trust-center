<script lang="ts">
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import { formatDate } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { HistoryEntry } from '#lib/server/audit/subject-names.ts';

	let {
		entries,
		locale,
		testId
	}: { entries: readonly HistoryEntry[]; locale: string; testId: string } = $props();
</script>

<ul class="grid gap-2 text-sm" data-testid={testId}>
	{#each entries as event (event.id)}
		<li class="grid gap-0.5">
			<span class="wrap-anywhere">{event.sentence}</span>
			<span class="flex flex-wrap gap-x-3 text-ink-muted">
				<span>{formatDate(event.at, locale)}</span>
				<AuditActionName action={event.action} />
			</span>
		</li>
	{:else}
		<li class="text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>
