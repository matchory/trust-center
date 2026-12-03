<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import Button from '$lib/components/ui/Button.svelte';

	let {
		href,
		variant,
		class: className = '',
		children,
		...rest
	}: {
		href: string;
		/** `action` and `outline` are the shared `Button` itself, so a link styled as
		 * a button can never drift from the buttons beside it. */
		variant: 'action' | 'outline' | 'text';
		children: Snippet;
		class?: string;
		// A narrow pass-through rather than every anchor attribute: `Button` types
		// its rest props for a <button> as well, and the event handler types of
		// the two elements do not unify.
	} & Pick<HTMLAnchorAttributes, 'aria-label' | 'download' | 'rel' | 'target'> & {
			[key: `data-${string}`]: string | undefined;
		} = $props();
</script>

{#if variant === 'text'}
	<a {href} {...rest} class="p-link{className ? ` ${className}` : ''}">{@render children()}</a>
{:else}
	<Button
		{href}
		variant={variant === 'action' ? 'action' : 'secondary'}
		class={className}
		{...rest}
	>
		{@render children()}
	</Button>
{/if}
