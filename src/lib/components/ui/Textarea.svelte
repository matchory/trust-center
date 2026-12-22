<script lang="ts">
	import { announceTyped } from './announce-typed';
	import { getFieldDescription } from './field-context';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	let {
		invalid = false,
		class: className = '',
		value,
		...rest
	}: HTMLTextareaAttributes & { invalid?: boolean; value?: string | null } = $props();

	const field = getFieldDescription();

	// As in `Input`: a reload that brings the same value must not undo what is being typed.
	const saved = $derived(value ?? '');
	let text = $derived(saved);
</script>

<textarea
	{...rest}
	{@attach announceTyped}
	bind:value={text}
	defaultValue={saved}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	aria-invalid={invalid || undefined}
	class="rounded-lg border bg-panel px-3 py-2 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{className ? ` ${className}` : ''}"></textarea>
