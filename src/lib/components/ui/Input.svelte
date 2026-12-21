<script lang="ts">
	import { getFieldDescription } from './field-context';
	import type { HTMLInputAttributes } from 'svelte/elements';

	// `class` is pulled out of the rest props on purpose. A literal `class=`
	// attribute written after `{...rest}` wins over a caller's, so spreading and
	// then setting the attribute would silently discard every `class` a call
	// site passes — a styling bug with no error and no type failure.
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

	const field = getFieldDescription();
</script>

<!-- `text-base`, and `Button` labels use the same step: a field and the button
     that submits it sit on one row (the audit log's filter, the search rows),
     and two type sizes on one baseline read as misaligned however equal the
     heights are. The field does not shrink to the button: typed text is what
     is read, and iOS zooms the page into any field under 16px on focus.
     `ink-faint` fails 4.5:1 and therefore lives here, on the placeholder and
     the disabled state, rather than anywhere a page could reach it. -->
<input
	{...rest}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	bind:value
	aria-invalid={invalid || undefined}
	class="h-9 rounded-lg border bg-panel px-3 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{mono ? ' font-mono' : ''}{className ? ` ${className}` : ''}"
/>
