<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		tone = 'neutral',
		class: className = '',
		children,
		...rest
	}: {
		tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
		children: import('svelte').Snippet;
	} & HTMLAttributes<HTMLSpanElement> = $props();

	const TONE = {
		neutral: 'bg-panel-muted text-ink-muted',
		ok: 'bg-ok-surface text-ok',
		warn: 'bg-warn-surface text-warn',
		danger: 'bg-danger-surface text-danger',
		info: 'bg-accent-surface text-accent'
	};
</script>

<span
	{...rest}
	class="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium {TONE[
		tone
	]}{className ? ` ${className}` : ''}"
>
	{@render children()}
</span>
