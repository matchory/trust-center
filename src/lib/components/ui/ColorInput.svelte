<script lang="ts">
	import { onMount } from 'svelte';
	import { isHexColour } from '#lib/contrast.ts';
	import Input from './Input.svelte';

	/**
	 * A colour as a swatch beside its hex. The hex field is the one that is
	 * named and posted, so a form has one value per colour, and with no
	 * JavaScript it is the whole control: an operator arrives holding a hex from
	 * a style guide, and typing it is the interaction this exists for. The
	 * swatch shows the colour and, once the page is interactive, opens the
	 * browser's picker; it is a native colour input with the browser's frame
	 * taken off, which is how the colour is drawn without a `style` attribute
	 * the Content-Security-Policy would refuse.
	 */
	let {
		id,
		name,
		value = $bindable(),
		saved,
		disabled = false,
		pickLabel,
		testId
	}: {
		/** For the `Field` around it (`for`), which must name the hex field. */
		id: string;
		name: string;
		value: string;
		/** The stored colour, which the swatch shows while the hex is half-typed. */
		saved: string;
		disabled?: boolean;
		pickLabel: string;
		testId: string;
	} = $props();

	// Disabled until hydrated: without JavaScript a pick would change nothing
	// that is posted, and a control that silently does nothing is worse than
	// none.
	let hydrated = $state(false);
	onMount(() => (hydrated = true));

	let valid = $derived(isHexColour(value));
	// The picker only takes a full lowercase hex; while the text is half-typed it
	// keeps showing the stored colour.
	let picked = $derived((valid ? value : saved).toLowerCase());

	// Both fields' `defaultValue` is the current value, so a form reset leaves
	// them as they are. A successful enhanced save resets the form before the
	// page's data reloads; a field without a default reset to empty text and a
	// black picker (the "NaN:1" and the all-black pickers), and one defaulting to
	// the stored value flashed the previous colour. What was just saved is what
	// is showing, so there is nothing for a reset to restore.
</script>

<div class="flex items-center gap-2">
	<input
		type="color"
		value={picked}
		defaultValue={picked}
		disabled={disabled || !hydrated}
		aria-label={pickLabel}
		data-testid="{testId}-swatch"
		oninput={(event) => (value = event.currentTarget.value)}
		class="size-9 shrink-0 cursor-pointer appearance-none rounded-lg border border-line-strong bg-panel p-[3px] disabled:cursor-default [&::-moz-color-swatch]:rounded-md [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0 {disabled
			? 'opacity-50'
			: ''}"
	/>
	<Input
		{id}
		{name}
		{value}
		oninput={(event) => (value = event.currentTarget.value)}
		defaultValue={value}
		{disabled}
		required
		pattern={'#[0-9a-fA-F]{6}'}
		maxlength={7}
		spellcheck="false"
		autocomplete="off"
		invalid={!disabled && !valid}
		mono
		data-testid={testId}
		class="w-28"
	/>
</div>
