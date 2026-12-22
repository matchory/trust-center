<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';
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
		/**
		 * The control's id, for a field that holds more than one control. A
		 * wrapping label names only its first labelable descendant, so a swatch
		 * written before its hex field would take the label, and a click on the
		 * label would open the colour picker instead of focusing the text.
		 */
		for?: string | null;
		hint?: string | null;
		error?: string | null;
		errorTestId?: string;
		/**
		 * Reads the error out as it appears, for one that arrives without a
		 * submission (a file refused as it is picked), where nothing else moves
		 * the reader's attention to it.
		 */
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

<!-- A wrapping <label> by default rather than a `for`/`id` pair: the control is
     usually the only one inside, and an id would have to be unique across a
     page that repeats fields per locale. A field with more than one control
     (a swatch and its hex) passes `for` and gets a `for`/`id` label instead,
     naming the control it means. The hint and the error line describe the
     control in both branches, through `field-context.ts`. -->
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
