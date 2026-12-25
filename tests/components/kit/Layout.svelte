<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { announcer } from '#lib/admin/announcer.svelte.ts';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	afterNavigate(announcer.clear);
</script>

<nav><a href="/en/elsewhere">Elsewhere</a></nav>
<main>{@render children()}</main>
<p class="sr-only" aria-live="polite" data-testid="admin-announcement">{announcer.text}</p>
