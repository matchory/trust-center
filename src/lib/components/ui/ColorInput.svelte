<script lang="ts">
	import { onMount } from 'svelte';
	import { isHexColour } from '#lib/contrast.ts';
	import Input from './Input.svelte';

	/** A native colour input draws the swatch, because the CSP refuses a `style` attribute. */
	let {
		id,
		name,
		value = $bindable(),
		saved,
		disabled = false,
		pickLabel,
		testId
	}: {
		id: string;
		name: string;
		value: string;
		saved: string;
		disabled?: boolean;
		pickLabel: string;
		testId: string;
	} = $props();

	// Without JavaScript a pick would change nothing that is posted.
	let hydrated = $state(false);
	onMount(() => (hydrated = true));

	let valid = $derived(isHexColour(value));
	let picked = $derived((valid ? value : saved).toLowerCase());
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
