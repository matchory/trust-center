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
		tone: 'ok' | 'warn' | 'danger' | 'neutral';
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
