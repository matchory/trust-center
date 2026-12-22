<script lang="ts">
	let { children }: { children: import('svelte').Snippet } = $props();
</script>

<dl
	class="grid max-w-2xl grid-cols-[fit-content(30%)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3 text-base
		sm:grid-cols-[fit-content(45%)_minmax(0,1fr)] sm:gap-x-8
		[&>dt]:text-sm [&>dt]:font-medium [&>dt]:text-ink-muted
		[&>dd]:wrap-anywhere [&>dd]:text-ink"
>
	{@render children()}
</dl>
