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
		/** Sections alternate ground and tint; never two tinted bands in a row (spec §5.3). */
		tinted?: boolean;
		/** The id of the band's heading: a section without a name is not a landmark. */
		labelledby: string;
		children: Snippet;
	} & HTMLAttributes<HTMLElement> = $props();
</script>

<section
	{...rest}
	aria-labelledby={labelledby}
	class="py-14{tinted ? ' bg-accent-surface' : ''}{className ? ` ${className}` : ''}"
>
	<!-- Full-bleed tint, content held to the portal's column (spec §5.3). -->
	<div class="mx-auto max-w-[1120px] px-8">
		{@render children()}
	</div>
</section>
