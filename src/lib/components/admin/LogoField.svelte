<script lang="ts">
	import { onDestroy } from 'svelte';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { logoFileProblem } from '#lib/admin/logo-file.ts';
	import { LOGO_CONTENT_TYPES } from '#lib/content-types.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';

	/**
	 * One logo slot of the branding form: what is stored, or the file just
	 * chosen, in a preview tile beside the drop target, and a button that
	 * removes the stored logo on its own.
	 *
	 * The chosen file is shown at once, from an object URL, and marked as not
	 * saved yet; the URL is revoked when the choice changes and when the slot
	 * goes away. A file the server would refuse (type or size) is refused here
	 * first, cleared, and never previewed.
	 */
	let {
		label,
		hint,
		name,
		testId,
		storedUrl,
		alt,
		dark = false,
		maxBytes,
		labels,
		remove
	}: {
		label: string;
		hint: string;
		/** The file field's name in the branding form. */
		name: 'logo' | 'logoDark';
		testId: string;
		/** The stored logo's versioned address, or null. */
		storedUrl: string | null;
		alt: string;
		/** Judged on the dark ground it is shown on, whatever the console's mode. */
		dark?: boolean;
		maxBytes: number;
		labels: {
			none: string;
			replace: string;
			unsaved: string;
			typeRefused: string;
			sizeRefused: string;
		};
		/** The removal button, present only while a logo is stored. */
		remove: { form: string; label: string; confirm: string };
	} = $props();

	const inputId = $props.id();

	let preview = $state<string | null>(null);
	let problem = $state<'type' | 'size' | null>(null);

	function release() {
		if (preview) URL.revokeObjectURL(preview);
		preview = null;
	}

	// `change` also arrives when the page clears the input after a save, and
	// from a drop (`FileDropzone` dispatches it), so the tile follows every way
	// the input's file can change.
	function pick(input: HTMLInputElement) {
		release();
		problem = null;
		const file = input.files?.[0];
		if (!file) return;

		problem = logoFileProblem(file, maxBytes);
		if (problem) {
			input.value = '';
			return;
		}
		preview = URL.createObjectURL(file);
	}

	onDestroy(release);

	let shown = $derived(preview ?? storedUrl);
</script>

<Field
	{label}
	for={inputId}
	{hint}
	error={problem === 'type' ? labels.typeRefused : problem === 'size' ? labels.sizeRefused : null}
	errorTestId="{testId}-refused"
	announce
>
	<div class="flex flex-wrap items-stretch gap-3">
		<div class="grid w-40 shrink-0 gap-1">
			<div
				data-testid="{testId}-preview"
				data-pending={preview ? 'true' : undefined}
				class="flex min-h-18 flex-1 items-center justify-center rounded-md border px-3 py-4 {dark
					? 'bg-[var(--ui-dark-canvas)]'
					: 'bg-panel-muted'} {preview ? 'border-dashed border-accent' : 'border-line'}"
			>
				{#if shown}
					<img src={shown} {alt} class="max-h-10 max-w-full" />
				{:else}
					<span class="text-sm {dark ? 'text-[color:var(--ui-dark-ink-muted)]' : 'text-ink-muted'}">
						{labels.none}
					</span>
				{/if}
			</div>
			{#if preview}
				<span class="text-sm text-ink-muted" data-testid="{testId}-unsaved">{labels.unsaved}</span>
			{/if}
		</div>

		<!-- `min-w-48`: on a phone the target wraps under the tile rather than
		     squeezing beside it until its button's label is cut off. -->
		<FileDropzone class="min-w-48 flex-1">
			<span>{labels.replace}</span>
			<!-- Described by the field's hint and by a refusal, which is announced
			     as it appears: it arrives as the file is picked, with nothing
			     submitted. -->
			<FieldControl>
				{#snippet children(describedBy)}
					<input
						id={inputId}
						type="file"
						data-testid={testId}
						{name}
						accept={LOGO_CONTENT_TYPES.join(',')}
						aria-describedby={describedBy}
						aria-invalid={problem ? 'true' : undefined}
						onchange={(event) => pick(event.currentTarget)}
						class="w-full min-w-0"
					/>
				{/snippet}
			</FieldControl>
		</FileDropzone>
	</div>

	{#if storedUrl}
		<!-- Its own form (the page's, named by `form`), so removing a logo saves
		     nothing else. A stored logo is always on the portal, so the removal
		     is always confirmed. -->
		<div>
			<Button
				variant="danger"
				size="sm"
				form={remove.form}
				name="variant"
				value={name}
				data-testid="{testId}-remove"
				onclick={(event) => {
					if (!confirm(remove.confirm)) event.preventDefault();
				}}
			>
				<Trash2 size={14} aria-hidden="true" />
				{remove.label}
			</Button>
		</div>
	{/if}
</Field>
