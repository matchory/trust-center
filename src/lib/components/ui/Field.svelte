<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import { setFieldDescription } from './field-context';

	let {
		label,
		hint = null,
		error = null,
		errorTestId,
		announce = false,
		for: controlId = null,
		children
	}: {
		label: string;
		/** The control's id, for a field with several: a wrapping label names only the first. */
		for?: string | null;
		hint?: string | null;
		error?: string | null;
		errorTestId?: string;
		announce?: boolean;
		children: import('svelte').Snippet;
	} = $props();

	const id = $props.id();
	setFieldDescription({
		get describedBy() {
			return [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
		}
	});
</script>

{#snippet body()}
	{@render children()}
	{#if hint}<span id="{id}-hint" class="text-sm text-ink-muted">{hint}</span>{/if}
	{#if error}
		<span
			id="{id}-error"
			role={announce ? 'alert' : undefined}
			data-testid={errorTestId}
			class="flex items-center gap-1 text-sm text-danger"
		>
			<CircleAlert size={13} class="shrink-0" aria-hidden="true" />
			{error}
		</span>
	{/if}
{/snippet}

{#if controlId}
	<div class="grid grid-cols-1 gap-1.5">
		<label for={controlId} class="text-sm font-medium text-ink">{label}</label>
		{@render body()}
	</div>
{:else}
	<label class="grid grid-cols-1 gap-1.5">
		<span class="text-sm font-medium text-ink">{label}</span>
		{@render body()}
	</label>
{/if}
