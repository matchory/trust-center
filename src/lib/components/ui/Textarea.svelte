<script lang="ts">
	import { announceTyped } from './announce-typed';
	import { getFieldDescription } from './field-context';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	let {
		invalid = false,
		heading = false,
		class: className = '',
		value,
		...rest
	}: HTMLTextareaAttributes & {
		invalid?: boolean;
		/** An editor's title, as in `Input`: one paragraph that wraps, so Enter adds no line. */
		heading?: boolean;
		value?: string | null;
	} = $props();

	const field = getFieldDescription();

	// As in `Input`: a reload that brings the same value must not undo what is being typed.
	const saved = $derived(value ?? '');
	let text = $derived(saved);

	const BOX = 'bg-panel px-3 py-2 text-base disabled:bg-panel-muted disabled:text-ink-faint';
	const HEADING =
		'field-sizing-content w-full resize-none bg-transparent px-2 py-1 text-2xl hover:border-line focus:border-line-strong';

	const onkeydown = (event: KeyboardEvent) => {
		if (event.key === 'Enter') event.preventDefault();
	};
</script>

<textarea
	{...heading && { rows: 1, onkeydown }}
	{...rest}
	{@attach announceTyped}
	bind:value={text}
	defaultValue={saved}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	aria-invalid={invalid || undefined}
	class="rounded-lg border text-ink placeholder:text-ink-faint {heading ? HEADING : BOX} {invalid
		? 'border-danger'
		: heading
			? 'border-transparent'
			: 'border-line-strong'}{className ? ` ${className}` : ''}"></textarea>
