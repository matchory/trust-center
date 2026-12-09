<script lang="ts">
	import type { HTMLSelectAttributes } from 'svelte/elements';

	let {
		invalid = false,
		class: className = '',
		children,
		...rest
	}: HTMLSelectAttributes & { invalid?: boolean; children: import('svelte').Snippet } = $props();
</script>

<select
	{...rest}
	aria-invalid={invalid || undefined}
	class="h-9 rounded-lg border bg-panel px-3 text-base text-ink disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{className ? ` ${className}` : ''}"
>
	{@render children()}
</select>
