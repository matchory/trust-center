<script lang="ts">
	import { getFieldDescription } from './field-context';
	import type { HTMLInputAttributes } from 'svelte/elements';

	// `class` is taken out of `rest`: a `class=` after `{...rest}` discards the caller's.
	let {
		invalid = false,
		mono = false,
		class: className = '',
		value,
		...rest
	}: HTMLInputAttributes & {
		invalid?: boolean;
		mono?: boolean;
		value?: string | number;
	} = $props();

	const field = getFieldDescription();

	// Two deriveds: a reload that brings the same value must not undo what is being typed.
	const saved = $derived(value);
	let text = $derived(saved);

	// What was typed before hydration fired no event a parent could hear.
	function announceTyped(input: HTMLInputElement) {
		if (input.value !== input.defaultValue) {
			input.dispatchEvent(new Event('input', { bubbles: true }));
		}
	}
</script>

<input
	{...rest}
	{@attach announceTyped}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	bind:value={text}
	defaultValue={saved ?? ''}
	aria-invalid={invalid || undefined}
	class="h-9 rounded-lg border bg-panel px-3 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{mono ? ' font-mono' : ''}{className ? ` ${className}` : ''}"
/>
