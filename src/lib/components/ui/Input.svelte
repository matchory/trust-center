<script lang="ts">
	import { announceTyped } from './announce-typed';
	import { getFieldDescription } from './field-context';
	import type { HTMLInputAttributes } from 'svelte/elements';

	// `class` is taken out of `rest`: a `class=` after `{...rest}` discards the caller's.
	let {
		invalid = false,
		mono = false,
		heading = false,
		class: className = '',
		value,
		...rest
	}: HTMLInputAttributes & {
		invalid?: boolean;
		mono?: boolean;
		/** An editor's title: large, and without a frame until it is used. */
		heading?: boolean;
		value?: string | number;
	} = $props();

	const field = getFieldDescription();

	// Two deriveds: a reload that brings the same value must not undo what is being typed.
	const saved = $derived(value);
	let text = $derived(saved);

	const BOX = 'h-9 bg-panel px-3 text-base disabled:bg-panel-muted disabled:text-ink-faint';
	const HEADING =
		'w-full bg-transparent px-2 py-1 text-2xl hover:border-line focus:border-line-strong';
</script>

<input
	{...rest}
	{@attach announceTyped}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	bind:value={text}
	defaultValue={saved ?? ''}
	aria-invalid={invalid || undefined}
	class="rounded-lg border text-ink placeholder:text-ink-faint {heading ? HEADING : BOX} {invalid
		? 'border-danger'
		: heading
			? 'border-transparent'
			: 'border-line-strong'}{mono ? ' font-mono' : ''}{className ? ` ${className}` : ''}"
/>
