<script lang="ts">
	let {
		field,
		messages,
		testId
	}: {
		field: string | null | undefined;
		messages: Record<string, () => string>;
		testId: string;
	} = $props();

	const message = $derived(field ? messages[field] : undefined);
</script>

{#if message}
	<p
		data-testid={testId}
		class="rounded-md border border-danger bg-danger-surface p-3 text-sm text-danger"
	>
		{message()}
	</p>
{/if}
