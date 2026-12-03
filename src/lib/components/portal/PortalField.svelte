<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { m } from '$lib/paraglide/messages.js';

	let {
		label,
		hint,
		error = null,
		optional = false,
		errorTestid,
		children
	}: {
		label: string;
		/** A snippet where part of the hint must be addressable on its own. */
		hint?: string | Snippet;
		error?: string | null;
		optional?: boolean;
		/** For a page whose error carried a test id before it moved into the field. */
		errorTestid?: string;
		/**
		 * The control, given the ids it must carry. A snippet rather than a fixed
		 * <input> because a field may be a <textarea>; `PORTAL_INPUT_CLASS` from
		 * `./styles` is its look.
		 */
		children: Snippet<[{ id: string; describedBy: string | undefined; invalid: boolean }]>;
	} = $props();

	const id = $props.id();

	// Hint before error, the order they are drawn in, so a screen reader reads
	// what the field wants and then what was wrong with it.
	let describedBy = $derived(
		[hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') ||
			undefined
	);
</script>

<!-- A `for`/`id` pair rather than a wrapping <label>: the hint and the error
     sit outside the label so they are not read as part of the field's name.
     The marker's space is non-breaking because a bare one at the start of the
     span is trimmed, and "(optional)" should not wrap away from its label. -->
<div class="grid gap-1.5">
	<label for={id} class="p-body font-medium text-ink">
		{label}{#if optional}<span class="font-normal text-ink-muted"
				>&nbsp;{m.portal_word_optional()}</span
			>{/if}
	</label>
	{@render children({ id, describedBy, invalid: Boolean(error) })}
	{#if hint}<p id="{id}-hint" class="p-small text-ink-muted">
			{#if typeof hint === 'string'}{hint}{:else}{@render hint()}{/if}
		</p>{/if}
	{#if error}
		<!-- A circle, not the warning triangle: a field error is not a notice
		     (spec §8, NOTICE-GLYPH-COLLISION). -->
		<p
			id="{id}-error"
			data-testid={errorTestid}
			class="p-small flex items-center gap-1.5 text-danger"
		>
			<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
			{error}
		</p>
	{/if}
</div>
