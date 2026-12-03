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

<!-- The band sits in the portal's column like everything else on the page, so
     its content lines up with the column without a wrapper of its own; the
     tint alone reaches the window's edges (`.p-band-tinted` in app.css). -->
<section
	{...rest}
	aria-labelledby={labelledby}
	class="py-14{tinted ? ' p-band-tinted' : ''}{className ? ` ${className}` : ''}"
>
	{@render children()}
</section>
