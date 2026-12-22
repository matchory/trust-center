<script lang="ts">
	let { children }: { children: import('svelte').Snippet } = $props();
</script>

<!-- The `dt` styling is here rather than at each call site: nine detail pages
     repeat the same two-column pattern. The term is carried by weight and colour,
     not by letter-spaced capitals: those are decoration, and they make a German
     compound like "Zugriffsregel" harder to read, not easier. On a phone the terms take less: the longest
     status pill does not wrap and has to fit beside them. -->
<dl
	class="grid max-w-2xl grid-cols-[fit-content(30%)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3 text-base
		sm:grid-cols-[fit-content(45%)_minmax(0,1fr)] sm:gap-x-8
		[&>dt]:text-sm [&>dt]:font-medium [&>dt]:text-ink-muted
		[&>dd]:wrap-anywhere [&>dd]:text-ink"
>
	{@render children()}
</dl>
