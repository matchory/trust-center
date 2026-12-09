<script lang="ts">
	let { children }: { children: import('svelte').Snippet } = $props();
</script>

<!-- The `dt` styling is here rather than at each call site: nine detail pages
     repeat the same two-column pattern. The term is carried by weight and colour,
     not by letter-spaced capitals: those are decoration, and they make a German
     compound like "Zugriffsregel" harder to read, not easier. -->
<dl
	class="grid max-w-2xl grid-cols-[auto_1fr] gap-x-8 gap-y-3 text-base
		[&>dt]:text-sm [&>dt]:font-medium [&>dt]:text-ink-muted
		[&>dt]:self-center [&>dd]:text-ink"
>
	{@render children()}
</dl>
