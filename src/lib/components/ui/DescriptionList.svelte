<script lang="ts">
	let { children }: { children: import('svelte').Snippet } = $props();
</script>

<!-- The `dt` styling is here rather than at each call site: nine detail pages
     repeat the same two-column pattern, and the micro-label treatment is what
     makes a dense `dl` scannable. -->
<dl
	class="grid max-w-2xl grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm
		[&>dt]:text-[11px] [&>dt]:font-medium [&>dt]:tracking-[0.06em] [&>dt]:text-ink-muted [&>dt]:uppercase
		[&>dt]:self-center [&>dd]:text-ink"
>
	{@render children()}
</dl>
