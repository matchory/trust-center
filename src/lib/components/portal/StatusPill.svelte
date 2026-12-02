<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { PILL_CLASS, PILL_TONE } from './styles';

	let {
		tone,
		class: className = '',
		children,
		...rest
	}: {
		/** Emitted as `data-tone` too, so a test can read the state without a class name. */
		tone: 'ok' | 'warn' | 'danger' | 'neutral';
		/** The word is required: status is never carried by colour alone (spec §5.2). */
		children: Snippet;
	} & HTMLAttributes<HTMLSpanElement> = $props();
</script>

<span
	data-tone={tone}
	{...rest}
	class="{PILL_CLASS} {PILL_TONE[tone]}{className ? ` ${className}` : ''}"
>
	{@render children()}
</span>
