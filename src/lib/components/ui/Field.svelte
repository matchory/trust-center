<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';

	let {
		label,
		hint = null,
		error = null,
		errorTestId,
		children
	}: {
		label: string;
		hint?: string | null;
		error?: string | null;
		errorTestId?: string;
		children: import('svelte').Snippet;
	} = $props();
</script>

<!-- A wrapping <label> rather than a `for`/`id` pair: the control is always the
     only one inside, and an id would have to be unique across a page that
     repeats fields per locale. -->
<label class="grid gap-1.5">
	<span class="text-sm font-medium text-ink">{label}</span>
	{@render children()}
	{#if hint}<span class="text-sm text-ink-muted">{hint}</span>{/if}
	{#if error}
		<span data-testid={errorTestId} class="flex items-center gap-1 text-sm text-danger">
			<CircleAlert size={13} class="shrink-0" aria-hidden="true" />
			{error}
		</span>
	{/if}
</label>
