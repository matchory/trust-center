<script lang="ts">
	import { onDestroy } from 'svelte';
	import { logoFileProblem } from '#lib/admin/logo-file.ts';
	import { LOGO_CONTENT_TYPES } from '#lib/content-types.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import { formatBytes } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		label,
		hint,
		name,
		testId,
		storedUrl,
		alt,
		dark = false,
		maxBytes,
		locale,
		remove
	}: {
		label: string;
		hint: string;
		name: 'logo' | 'logoDark';
		testId: string;
		storedUrl: string | null;
		alt: string;
		dark?: boolean;
		maxBytes: number;
		locale: string;
		remove: { form: string; action: string; label: string; confirm: string };
	} = $props();

	const inputId = $props.id();

	let preview = $state<string | null>(null);
	let problem = $state<'type' | 'size' | null>(null);

	function release() {
		if (preview) URL.revokeObjectURL(preview);
		preview = null;
	}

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
	error={problem === 'type'
		? m.admin_branding_logo_type_refused()
		: problem === 'size'
			? m.admin_branding_logo_size_refused({ limit: formatBytes(maxBytes, locale) })
			: null}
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
						{m.admin_branding_logo_none()}
					</span>
				{/if}
			</div>
			{#if preview}
				<span class="text-sm text-ink-muted" data-testid="{testId}-unsaved">
					{m.admin_branding_logo_unsaved()}
				</span>
			{/if}
		</div>

		<FileDropzone class="min-w-48 flex-1">
			<span>{m.admin_branding_logo_replace()}</span>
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
		<ConfirmAction
			action={remove.action}
			via={{ form: remove.form, name: 'variant', value: name }}
			label={remove.label}
			sentence={remove.confirm}
			testId="{testId}-remove"
			size="sm"
		/>
	{/if}
</Field>
