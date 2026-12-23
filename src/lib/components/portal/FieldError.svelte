<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		class: className = '',
		children,
		...rest
	}: { children: Snippet } & HTMLAttributes<HTMLParagraphElement> = $props();
</script>

<p
	{...rest}
	class="flex items-center gap-1.5 p-small text-danger{className ? ` ${className}` : ''}"
>
	<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
	{@render children()}
</p>
