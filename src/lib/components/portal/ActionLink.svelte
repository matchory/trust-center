<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import Button from '#lib/components/ui/Button.svelte';

	let {
		href,
		variant,
		class: className = '',
		children,
		...rest
	}: {
		href: string;
		variant: 'action' | 'outline' | 'text';
		children: Snippet;
		class?: string;
		// Not every anchor attribute: `Button` types its handlers for a <button>, and the two do not
		// unify.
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
