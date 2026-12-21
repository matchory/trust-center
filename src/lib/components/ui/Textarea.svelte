<script lang="ts">
	import { getFieldDescription } from './field-context';
	import { browser } from '$app/env';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	// `value` is rendered as the element's child text, not passed through as an
	// attribute: `<textarea>` has no `value` content attribute, so an attribute is
	// silently dropped by the browser and the field renders empty. Child text is
	// what the server must emit for the stored content to survive without
	// JavaScript — these are translation editors, and an empty field that saves
	// over stored text is data loss.
	//
	// The newline `content` prepends is required, not cosmetic: the HTML parser
	// drops one U+000A immediately after the open tag, so a stored value that
	// begins with a blank line came back one newline short, and the next save
	// wrote the shortened text back. The extra newline is the one the parser
	// eats, leaving `value` itself intact.
	//
	// Only the server's output goes through that parser. In the browser the text
	// is assigned as the field's value, where nothing eats the newline: a value
	// that changes after hydration, as a refused form's text handed back does,
	// would arrive with a blank first line.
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
