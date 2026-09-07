<script lang="ts">
	let {
		message,
		children = null
	}: { message: string; children?: import('svelte').Snippet | null } = $props();
</script>

<div class="grid justify-items-center gap-3 px-4 py-10 text-center">
	<p class="text-sm text-ink-muted">{message}</p>
	{#if children}{@render children()}{/if}
</div>
