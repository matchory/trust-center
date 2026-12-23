<script lang="ts">
	import type { Snippet } from 'svelte';
	import { getFieldDescription } from './field-context';

	/** For a raw control, whose author sits above the `Field` and cannot read its context. */
	let { children }: { children: Snippet<[string | undefined]> } = $props();

	const description = getFieldDescription();
</script>

{@render children(description?.describedBy)}
