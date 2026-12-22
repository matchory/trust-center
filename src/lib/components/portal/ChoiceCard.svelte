<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		name,
		value,
		checked = false,
		title,
		description,
		compact = false,
		'data-testid': testid,
		'aria-describedby': describedBy,
		children
	}: {
		name: string;
		value: string;
		checked?: boolean;
		title: string;
		description?: string;
		/**
		 * One row of a bordered list rather than a card of its own, its
		 * description cut to a line: for a list that can hold forty.
		 */
		compact?: boolean;
		/** On the checkbox itself, which is what a test checks and reads. */
		'data-testid'?: string;
		/** A refusal about the whole group, said again by each of its boxes. */
		'aria-describedby'?: string;
		/** Trailing content, usually the pill that says how the document is shared. */
		children?: Snippet;
	} = $props();
</script>

<!-- A native checkbox inside its label, and the selected look from
     `:has(:checked)`: the card works and shows its state with JavaScript off,
     and the whole card is the click target. A grid rather than a row so that
     below 640px the trailing pill moves under the text instead of squeezing
     the title into a word per line. -->
<label
	class="grid cursor-pointer grid-cols-[18px_minmax(0,1fr)] items-start gap-x-3.5 bg-panel px-4 has-[input:checked]:bg-accent-surface min-[640px]:grid-cols-[18px_minmax(0,1fr)_auto] {compact
		? 'gap-y-1 py-2'
		: 'gap-y-2 rounded-[var(--ui-radius)] border border-line-strong py-3.5 has-[input:checked]:border-accent'}"
>
	<input
		type="checkbox"
		{name}
		{value}
		{checked}
		data-testid={testid}
		aria-describedby={describedBy}
		class="mt-[3px] size-[18px] accent-accent"
	/>
	<span class="grid min-w-0 flex-1">
		<!-- A document's name is operator text, and a German compound is one word
		     wider than a phone: it wraps rather than widening the page. -->
		<span class="font-medium wrap-anywhere">{title}</span>
		{#if description}<span
				class="p-small text-ink-muted wrap-anywhere {compact ? 'line-clamp-1' : ''}"
			>
				{description}
			</span>{/if}
	</span>
	{#if children}<span
			class="col-start-2 justify-self-start min-[640px]:col-start-3 min-[640px]:row-start-1 min-[640px]:self-center"
		>
			{@render children()}
		</span>{/if}
</label>
