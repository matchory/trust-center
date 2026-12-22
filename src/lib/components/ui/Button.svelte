<script lang="ts">
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
	import { submitGuard } from '#lib/admin/submit-guard.svelte.ts';

	// Narrowed: a plain intersection gives `type` a type that fails at every call site.
	type Props = {
		variant?: 'primary' | 'action' | 'secondary' | 'danger' | 'ghost';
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
		primary: 'bg-accent text-accent-ink hover:bg-accent-hover active:bg-accent-hover',
		action: 'bg-action text-action-ink hover:bg-action-hover active:bg-action-hover',
		secondary: 'border border-line-strong bg-panel text-ink hover:bg-panel-muted active:bg-line',
		danger:
			'border border-danger bg-panel text-danger hover:bg-danger-surface active:bg-danger active:text-accent-ink',
		ghost: 'text-ink-muted hover:bg-panel-muted hover:text-ink active:bg-line'
	};

	// A minimum, not a fixed height: the portal restyles `md` (app.css, `.portal-shell`)
	// and long labels wrap.
	const SIZE = { sm: 'min-h-8 px-2.5 py-0.5 text-base', md: 'min-h-9 px-3.5 py-1 text-base' };

	let classes = $derived(
		`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium ${VARIANT[variant]} ${SIZE[size]}` +
			' disabled:border-line disabled:bg-panel-muted disabled:text-ink-faint' +
			' aria-busy:cursor-progress motion-safe:aria-busy:animate-pulse' +
			(className ? ` ${className}` : '')
	);

	// `aria-disabled`, not `disabled`: a fast save would flash every button on the page.
	let element = $state<HTMLButtonElement>();
	let inFlight = $derived((rest.type ?? 'submit') === 'submit' && submitGuard.busy);
	let busy = $derived(inFlight && element !== undefined && submitGuard.pressed === element);
</script>

{#if href}
	<a
		data-variant={variant}
		data-size={size}
		{href}
		{...rest as HTMLAnchorAttributes}
		class={classes}
	>
		{@render children()}
	</a>
{:else}
	<button
		data-variant={variant}
		data-size={size}
		{...rest as HTMLButtonAttributes}
		bind:this={element}
		aria-disabled={inFlight && !busy ? 'true' : rest['aria-disabled']}
		aria-busy={busy ? 'true' : rest['aria-busy']}
		onclick={(event) => {
			if (inFlight) {
				event.preventDefault();
				return;
			}
			rest.onclick?.(event);
		}}
		class={classes}
	>
		{@render children()}
	</button>
{/if}
