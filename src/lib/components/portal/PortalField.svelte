<script lang="ts">
	import FieldError from '#lib/components/portal/FieldError.svelte';
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		label,
		hint,
		error = null,
		optional = false,
		errorTestid,
		children
	}: {
		label: string;
		hint?: string | Snippet;
		error?: string | null;
		optional?: boolean;
		errorTestid?: string;
		children: Snippet<[{ id: string; describedBy: string | undefined; invalid: boolean }]>;
	} = $props();

	const id = $props.id();

	let describedBy = $derived(
		[hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') ||
			undefined
	);
</script>

<!-- The marker's space is non-breaking: a plain one at the start of the span is trimmed. -->
<div class="grid gap-1.5">
	<label for={id} class="p-body font-medium text-ink">
		{label}{#if optional}<span class="font-normal text-ink-muted">
				&nbsp;{m.portal_word_optional()}
			</span>{/if}
	</label>
	{@render children({ id, describedBy, invalid: Boolean(error) })}
	{#if hint}<p id="{id}-hint" class="p-small text-ink-muted">
			{#if typeof hint === 'string'}{hint}{:else}{@render hint()}{/if}
		</p>{/if}
	{#if error}
		<FieldError id="{id}-error" data-testid={errorTestid}>
			{error}
		</FieldError>
	{/if}
</div>
