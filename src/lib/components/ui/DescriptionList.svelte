<script lang="ts">
	let { children }: { children: import('svelte').Snippet } = $props();
</script>

<dl
	class="grid max-w-2xl grid-cols-[auto_1fr] gap-x-8 gap-y-3 text-base
		[&>dt]:text-sm [&>dt]:font-medium [&>dt]:text-ink-muted
		[&>dt]:self-center [&>dd]:text-ink"
>
	{@render children()}
</dl>
