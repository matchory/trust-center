<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { onMount, tick, type Snippet } from 'svelte';

	let {
		open = $bindable(false),
		wide,
		label,
		lockScroll = false,
		class: className,
		'data-testid': testid,
		children
	}: {
		open?: boolean;
		/** The media query past which the drawer's trigger is gone. */
		wide: string;
		label: string;
		lockScroll?: boolean;
		class: string;
		'data-testid': string;
		children: Snippet;
	} = $props();

	let dialog = $state<HTMLDialogElement>();

	export async function show() {
		open = true;
		await tick();
		dialog?.showModal();
		if (lockScroll) document.documentElement.style.overflow = 'hidden';
	}

	/** A link inside calls this on its click: closing later hands focus back to the trigger. */
	export function close() {
		dialog?.close();
	}

	function unlock() {
		if (lockScroll) document.documentElement.style.overflow = '';
	}

	onMount(() => {
		// A modal left open past the width would keep the page inert behind an undrawn drawer.
		const query = window.matchMedia(wide);
		const closeWhenWide = () => query.matches && close();
		query.addEventListener('change', closeWhenWide);
		return () => {
			query.removeEventListener('change', closeWhenWide);
			// Torn down while open, the dialog never fires its close event.
			unlock();
		};
	});

	afterNavigate(close);
</script>

<!-- The content fills the dialog, so a click on the dialog itself is on the backdrop. -->
<dialog
	bind:this={dialog}
	data-testid={testid}
	aria-label={label}
	onclose={() => {
		open = false;
		unlock();
	}}
	onclick={(event) => event.target === dialog && close()}
	class="h-dvh max-h-none max-w-[85vw] bg-panel text-ink backdrop:bg-canvas/70 backdrop:backdrop-blur-sm {className}"
>
	{#if open}{@render children()}{/if}
</dialog>
