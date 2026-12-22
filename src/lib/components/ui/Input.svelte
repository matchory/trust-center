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
		value,
		...rest
	}: HTMLInputAttributes & {
		invalid?: boolean;
		mono?: boolean;
		value?: string | number;
	} = $props();

	const field = getFieldDescription();

	// A value that goes away (a filter cleared by a link) is an empty field, not
	// `undefined`: set as the default it became the text "undefined", which a
	// form reset then put on screen, and set as the value it emptied the field
	// again on every later update. A field never given one is left alone, so
	// what was typed before the page started stays.
	let given = false;
	const text = $derived.by(() => {
		given ||= value !== undefined;
		return given ? (value ?? '') : undefined;
	});
</script>

<!-- `text-base`, and `Button` labels use the same step: a field and the button
     that submits it sit on one row (the audit log's filter, the search rows),
     and two type sizes on one baseline read as misaligned however equal the
     heights are. The field does not shrink to the button: typed text is what
     is read, and iOS zooms the page into any field under 16px on focus.
     `ink-faint` fails 4.5:1 and therefore lives here, on the placeholder and
     the disabled state, rather than anywhere a page could reach it. -->
<!-- One-way, never `bind:value`: a bound prop that the parent passes without
     a binding is re-derived whenever the parent's data object is replaced, and
     the re-derivation put the saved value back over what was being typed each
     time any other form on the page was submitted. A caller that follows the
     typing passes `oninput`; one fed from saved data passes only `value`, and
     an unchanged string moves nothing. The default value follows it too: an
     enhanced save resets its form, and a field created in the browser has no
     default of its own, so the reset emptied it (the bound version restored
     itself on reset; this one must say what to restore to). -->
<input
	{...rest}
	aria-describedby={rest['aria-describedby'] ?? field?.describedBy}
	value={text}
	defaultValue={rest.defaultValue ?? text}
	aria-invalid={invalid || undefined}
	class="h-9 rounded-lg border bg-panel px-3 text-base text-ink placeholder:text-ink-faint disabled:bg-panel-muted disabled:text-ink-faint {invalid
		? 'border-danger'
		: 'border-line-strong'}{mono ? ' font-mono' : ''}{className ? ` ${className}` : ''}"
/>
