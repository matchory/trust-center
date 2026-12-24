<script lang="ts">
	import { onMount } from 'svelte';
	import '../app.css';
	import '@fontsource-variable/atkinson-hyperlegible-next';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();

	// `/de` and `/en` share this tree, so nothing else updates `<html lang>`, which `getLocale()`
	// reads. Before the DOM update, so the `{#key}` block re-renders in the new locale.
	$effect.pre(() => {
		document.documentElement.lang = data.locale;
	});

	// The last mount of a page load: what the browser tests wait for before they type.
	onMount(() => {
		document.documentElement.dataset.hydrated = '';
	});
</script>

{#key data.locale}
	{@render children()}
{/key}
