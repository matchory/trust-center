<script lang="ts">
	import { getFieldDescription } from './field-context';
	import { browser } from '$app/env';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	// Child text: a <textarea> has no `value` attribute, so the server would render it empty. The
	// leading newline is the one the HTML parser drops, which the browser's own assignment does not.
	let {
		invalid = false,
		class: className = '',
		value = '',
		...rest
	}: HTMLTextareaAttributes & { invalid?: boolean } = $props();

	const field = getFieldDescription();

	let content = $derived(browser ? (value ?? '') : `\n${value ?? ''}`);
</script>

<textarea
	{...rest}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	aria-invalid={invalid || undefined}
	class="rounded-lg border bg-panel px-3 py-2 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{className ? ` ${className}` : ''}">{content}</textarea
>
