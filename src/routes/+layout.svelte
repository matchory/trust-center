<script lang="ts">
	import { onMount } from 'svelte';
	import '../app.css';
	import '@fontsource-variable/atkinson-hyperlegible-next';
	import { hydration } from '#lib/hydration.svelte.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	// The last mount of a page load: what the browser tests wait for before they type.
	onMount(() => {
		document.documentElement.dataset.hydrated = '';
		hydration.done = true;
	});
</script>

{@render children()}
