<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		tinted = false,
		labelledby,
		class: className = '',
		children,
		...rest
	}: {
		tinted?: boolean;
		labelledby: string;
		children: Snippet;
	} & HTMLAttributes<HTMLElement> = $props();
</script>

<section
	{...rest}
	aria-labelledby={labelledby}
	class="py-14{tinted ? ' p-band-tinted' : ''}{className ? ` ${className}` : ''}"
>
	{@render children()}
</section>
