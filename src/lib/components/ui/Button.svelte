<script lang="ts">
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

	// The anchor attributes are narrowed to those the button type does not
	// already claim. A plain intersection makes `type` the intersection of
	// `"submit" | "reset" | "button"` and `string`, which svelte-check reports
	// at every call site rather than here.
	type Props = {
		variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
		size?: 'sm' | 'md';
		href?: string;
		children: import('svelte').Snippet;
	} & HTMLButtonAttributes &
		Omit<HTMLAnchorAttributes, keyof HTMLButtonAttributes>;

	let {
		variant = 'secondary',
		size = 'md',
		href,
		class: className = '',
		children,
		...rest
	}: Props = $props();

	const VARIANT = {
		primary: 'bg-accent text-accent-ink hover:bg-accent-hover',
		secondary: 'border border-line-strong bg-panel text-ink hover:bg-panel-muted',
		danger: 'border border-danger bg-panel text-danger hover:bg-danger-surface',
		ghost: 'text-ink-muted hover:bg-panel-muted hover:text-ink'
	};

	const SIZE = { sm: 'px-2 py-1 text-sm', md: 'px-3 py-1.5 text-sm' };

	// `className` is appended rather than left in `rest`: a literal `class=`
	// after `{...rest}` would discard whatever the call site passed.
	let classes = $derived(
		`inline-flex items-center gap-1.5 rounded-md font-medium disabled:opacity-50 ${VARIANT[variant]} ${SIZE[size]}${className ? ` ${className}` : ''}`
	);
</script>

{#if href}
	<a {href} {...rest as HTMLAnchorAttributes} class={classes}>{@render children()}</a>
{:else}
	<button {...rest as HTMLButtonAttributes} class={classes}>{@render children()}</button>
{/if}
