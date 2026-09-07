<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';

	// `rest` exists for `data-testid`: the portal's empty states carry ids that
	// the e2e suite asserts on (`access-empty` is one), and a primitive that
	// swallowed them would have meant keeping a bare <p> at those call sites
	// just to hold an attribute. `children` is omitted from the element
	// attributes rather than merged, because Svelte's own `HTMLAttributes`
	// declares it non-nullable and the intersection with the optional snippet
	// below is `Snippet`.
	let {
		message,
		children = null,
		...rest
	}: { message: string; children?: import('svelte').Snippet | null } & Omit<
		HTMLAttributes<HTMLDivElement>,
		'children'
	> = $props();
</script>

<div {...rest} class="grid justify-items-center gap-3 px-4 py-10 text-center">
	<p class="text-sm text-ink-muted">{message}</p>
	{#if children}{@render children()}{/if}
</div>
