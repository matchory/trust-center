<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		class: className = '',
		children,
		...rest
	}: { children: Snippet } & HTMLAttributes<HTMLParagraphElement> = $props();
</script>

<!-- What a form says is wrong, under a field or for the form as a whole. A
     circle, not the warning triangle: a field error is not a notice (spec §8,
     NOTICE-GLYPH-COLLISION). One component so the glyph is not kept by copying. -->
<p
	{...rest}
	class="flex items-center gap-1.5 p-small text-danger{className ? ` ${className}` : ''}"
>
	<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
	{@render children()}
</p>
