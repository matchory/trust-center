<script lang="ts">
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
	import { submitGuard } from '#lib/admin/submit-guard.svelte.ts';

	// The anchor attributes are narrowed to those the button type does not
	// already claim. A plain intersection makes `type` the intersection of
	// `"submit" | "reset" | "button"` and `string`, which svelte-check reports
	// at every call site rather than here.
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
		// The one main button per portal screen, on the operator's action colour.
		action: 'bg-action text-action-ink hover:bg-action-hover active:bg-action-hover',
		secondary: 'border border-line-strong bg-panel text-ink hover:bg-panel-muted active:bg-line',
		// A10: destructive is outlined until pressed, and fills only on :active,
		// so it can never be hit by muscle memory aimed at a filled button.
		danger:
			'border border-danger bg-panel text-danger hover:bg-danger-surface active:bg-danger active:text-accent-ink',
		ghost: 'text-ink-muted hover:bg-panel-muted hover:text-ink active:bg-line'
	};

	// A minimum height, the same as `Input`'s and `Select`'s (`h-9`; `sm` is
	// `h-8`), so a button beside a field lines up with it whatever its variant:
	// height by padding made a bordered button 2px taller than a borderless one
	// and both shorter than the field. A minimum rather than a fixed height,
	// because the portal restyles `md` by padding and font size (app.css,
	// `.portal-shell`) and a fixed one would clip its buttons, and because a
	// long label that wraps must still fit.
	// The fields' type step (`text-base`) too, so a label and a typed value on
	// one row share a baseline size; the vertical padding is what leaves the
	// 24px line inside the 36px and 32px boxes, border included.
	const SIZE = { sm: 'min-h-8 px-2.5 py-0.5 text-base', md: 'min-h-9 px-3.5 py-1 text-base' };

	// `className` is appended rather than left in `rest`: a literal `class=`
	// after `{...rest}` would discard whatever the call site passed.
	// A muted fill rather than `opacity-50`: a translucent button over a tinted
	// row reads as a rendering artefact, and A10 draws it as a flat fill.
	let classes = $derived(
		`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium ${VARIANT[variant]} ${SIZE[size]}` +
			' disabled:border-line disabled:bg-panel-muted disabled:text-ink-faint' +
			// The busy cue changes neither size nor colour, so nothing moves.
			' aria-busy:cursor-progress motion-safe:aria-busy:animate-pulse' +
			(className ? ` ${className}` : '')
	);

	// A button that submits is unavailable while a guarded form on the page is
	// still saving: its own form would be sent with a version about to change
	// (see `guardSubmit`). Conveyed by `aria-disabled` and a refused click, not by
	// `disabled` and its muted fill, so a save that answers at once does not
	// flash every button on the page. The one that was pressed says it is busy
	// instead. Only ever true in the browser, so the page a server renders, and
	// one without JavaScript, is the same as it was.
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
			// Enter and Space on a button arrive as a click too, so this covers the
			// keyboard; the guard's `cancel()` remains the guarantee.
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
