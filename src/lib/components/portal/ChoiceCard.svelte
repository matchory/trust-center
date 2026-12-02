<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		name,
		value,
		checked = false,
		title,
		description,
		'data-testid': testid,
		children
	}: {
		name: string;
		value: string;
		checked?: boolean;
		title: string;
		description?: string;
		/** On the checkbox itself, which is what a test checks and reads. */
		'data-testid'?: string;
		/** Trailing content, usually the pill that says how the document is shared. */
		children?: Snippet;
	} = $props();
</script>

<!-- A native checkbox inside its label, and the selected look from
     `:has(:checked)`: the card works and shows its state with JavaScript off,
     and the whole card is the click target. -->
<label
	class="flex cursor-pointer items-start gap-3.5 rounded-[var(--ui-radius)] border border-line-strong bg-panel px-4 py-3.5 has-[input:checked]:border-accent has-[input:checked]:bg-accent-surface"
>
	<input
		type="checkbox"
		{name}
		{value}
		{checked}
		data-testid={testid}
		class="mt-[3px] size-[18px] shrink-0 accent-accent"
	/>
	<span class="grid min-w-0 flex-1">
		<span class="font-medium">{title}</span>
		{#if description}<span class="p-small text-ink-muted">{description}</span>{/if}
	</span>
	{#if children}<span class="self-center">{@render children()}</span>{/if}
</label>
