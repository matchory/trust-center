<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import type { Component } from 'svelte';

	// `rest` exists for `data-testid`: the portal's empty states carry ids that
	// the e2e suite asserts on (`access-empty` is one), and a primitive that
	// swallowed them would have meant keeping a bare <p> at those call sites
	// just to hold an attribute. `children` is omitted from the element
	// attributes rather than merged, because Svelte's own `HTMLAttributes`
	// declares it non-nullable and the intersection with the optional snippet
	// below is `Snippet`.
	let {
		message = null,
		icon = null,
		title = null,
		children = null,
		...rest
	}: {
		/** Optional only beside a title: a state that is true for one role and
		 * not another (the agents page) keeps its title and drops the sentence. */
		message?: string | null;
		icon?: Component | null;
		title?: string | null;
		children?: import('svelte').Snippet | null;
	} & Omit<HTMLAttributes<HTMLDivElement>, 'children'> = $props();
</script>

<div {...rest} class="grid justify-items-center gap-3 px-4 py-10 text-center">
	{#if icon}
		{@const Glyph = icon}
		<!-- `text-ink-muted`, not `-faint`: the palette guard (admin-palette.test.ts)
		     reserves `-faint` for `placeholder:`/`disabled:` because it fails
		     4.5:1 and must never carry information — an aria-hidden icon that
		     still needs to read as "there's a state here" doesn't qualify. -->
		<Glyph size={24} class="text-ink-muted" aria-hidden="true" />
	{/if}
	{#if title}<p class="text-lg text-ink">{title}</p>{/if}
	{#if message}<p class="max-w-sm text-base text-ink-muted">{message}</p>{/if}
	{#if children}{@render children()}{/if}
</div>
