<script lang="ts">
	import type { Snippet } from 'svelte';
	import { getFieldDescription } from './field-context';

	/**
	 * Hands a `Field`'s hint and error ids to a raw control the primitives do
	 * not cover (a native file input, a checkbox): `Field` cannot reach the
	 * attributes of a caller's markup, and the caller's own component sits
	 * above the `Field` and so cannot read its context.
	 *
	 *     <FieldControl>
	 *       {#snippet children(describedBy)}<input aria-describedby={describedBy} />{/snippet}
	 *     </FieldControl>
	 */
	let { children }: { children: Snippet<[string | undefined]> } = $props();

	const description = getFieldDescription();
</script>

{@render children(description?.describedBy)}
