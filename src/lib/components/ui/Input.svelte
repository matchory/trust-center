<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	// `class` is taken out of `rest`: a `class=` after `{...rest}` discards the caller's.
	let {
		invalid = false,
		mono = false,
		class: className = '',
		value = $bindable(),
		...rest
	}: HTMLInputAttributes & {
		invalid?: boolean;
		mono?: boolean;
		value?: string | number;
	} = $props();
</script>

<input
	{...rest}
	bind:value
	aria-invalid={invalid || undefined}
	class="h-9 rounded-lg border bg-panel px-3 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{mono ? ' font-mono' : ''}{className ? ` ${className}` : ''}"
/>
