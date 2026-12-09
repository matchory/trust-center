<script lang="ts">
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
	let {
		invalid = false,
		class: className = '',
		value = '',
		...rest
	}: HTMLTextareaAttributes & { invalid?: boolean } = $props();

	let content = $derived(`\n${value ?? ''}`);
</script>

<textarea
	{...rest}
	aria-invalid={invalid || undefined}
	class="rounded-lg border bg-panel px-3 py-2 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{className ? ` ${className}` : ''}">{content}</textarea
>
