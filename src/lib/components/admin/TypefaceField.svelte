<script lang="ts">
	import { tick } from 'svelte';
	import Upload from '@lucide/svelte/icons/upload';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import {
		coversRegular,
		FONT_FILE_ACCEPT,
		fontFilesTooLarge,
		MAX_FONT_BYTES,
		MAX_FONT_FACES,
		MAX_FONT_SOURCE_BYTES,
		MAX_FONT_UPLOAD_BYTES
	} from '#lib/font-faces.ts';
	import { formatBytes } from '#lib/format.ts';
	import { hydration } from '#lib/hydration.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	/** No preview of an unsaved Google family: it would load from Google, which the CSP refuses. */
	type Face = {
		key: string;
		weight: { min: number; max: number };
		style: 'normal' | 'italic';
		fileName: string | null;
		url: string;
	};
	type Family = { family: string; category: string };

	let {
		faces,
		googleFont,
		googleFontsEnabled,
		googleFonts,
		locale,
		refusal,
		removeForm,
		removeAction,
		chosen = $bindable(null)
	}: {
		faces: Face[];
		googleFont: { family: string; licence: string } | null;
		googleFontsEnabled: boolean;
		googleFonts: Promise<{ live: boolean; families: Family[] }>;
		locale: string;
		refusal: {
			field: string;
			message: string;
			file?: string;
			other?: string;
		} | null;
		removeForm: string;
		removeAction: string;
		chosen?: string | null;
	} = $props();

	const uid = $props.id();
	const listId = `${uid}-families`;
	const ERROR_ID = 'branding-font-error';

	let query = $state('');
	let typing = $state(false);
	let open = $state(false);
	let active = $state(-1);
	let showUpload = $state(false);
	let chosenFiles = $state<string[]>([]);
	let tooMuch = $state(false);
	let fileInput = $state<HTMLInputElement>();
	let dropzone = $state<FileDropzone>();

	let limit = $derived(formatBytes(MAX_FONT_BYTES, locale));
	let source = $derived(formatBytes(MAX_FONT_SOURCE_BYTES, locale));
	let pickerRefused = $derived(!tooMuch && refusal?.field === 'googleFamily');
	let filesRefused = $derived(tooMuch || refusal?.field === 'fontFiles');

	let live = $state(true);
	$effect(() => {
		let current = true;
		googleFonts.then((list) => current && (live = list.live)).catch(() => undefined);
		return () => (current = false);
	});

	let uploadOpen = $derived(
		!hydration.done || showUpload || !googleFontsEnabled || !live || filesRefused
	);

	const WEIGHT_NAMES: Record<number, () => string> = {
		100: m.admin_branding_font_weight_100,
		200: m.admin_branding_font_weight_200,
		300: m.admin_branding_font_weight_300,
		400: m.admin_branding_font_weight_400,
		500: m.admin_branding_font_weight_500,
		600: m.admin_branding_font_weight_600,
		700: m.admin_branding_font_weight_700,
		800: m.admin_branding_font_weight_800,
		900: m.admin_branding_font_weight_900
	};

	function faceLabel(face: Face): string {
		const { min, max } = face.weight;
		const name = WEIGHT_NAMES[min];
		const upright =
			min !== max
				? m.admin_branding_font_face_variable({ min, max })
				: name
					? m.admin_branding_font_face_static({ name: name(), weight: min })
					: m.admin_branding_font_face_weight({ weight: min });
		return face.style === 'italic' ? m.admin_branding_font_face_italic({ face: upright }) : upright;
	}

	const CATEGORIES: Record<string, () => string> = {
		'Sans Serif': m.admin_branding_font_category_sans,
		Serif: m.admin_branding_font_category_serif,
		Display: m.admin_branding_font_category_display,
		Handwriting: m.admin_branding_font_category_handwriting,
		Monospace: m.admin_branding_font_category_monospace
	};
	const category = (name: string) => CATEGORIES[name]?.() ?? name;

	const LICENCES: Record<string, string> = {
		ofl: 'SIL Open Font License 1.1',
		apache2: 'Apache License 2.0',
		ufl: 'Ubuntu Font Licence 1.0'
	};

	const SHOWN = 40;
	function matches(families: Family[], typed: string): Family[] {
		const needle = typed.trim().toLowerCase();
		const found = needle
			? families.filter((family) => family.family.toLowerCase().includes(needle))
			: families;
		return found.slice(0, SHOWN);
	}

	const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

	function chosenIs(family: string | null) {
		chosen = family;
		if (family === null) return;
		tooMuch = false;
		if (fileInput) {
			fileInput.value = '';
			chosenFiles = [];
			dropzone?.refresh();
		}
	}

	function choose(family: string) {
		chosenIs(family);
		query = family;
		typing = false;
		open = false;
		active = -1;
	}

	/** An exact name counts at once: chosen on leaving the field, it would move a button being pressed. */
	function typed(value: string, families: Family[]) {
		query = value;
		typing = true;
		open = true;
		active = -1;
		const named = families.find((family) => sameName(family.family, value));
		if (named?.family !== (chosen ?? undefined)) chosenIs(named?.family ?? null);
	}

	let previousChoice: string | null = null;
	$effect(() => {
		if (previousChoice !== null && chosen === null && sameName(query, previousChoice)) query = '';
		previousChoice = chosen;
	});

	function clearChoice() {
		chosen = null;
		query = '';
	}

	async function keydown(event: KeyboardEvent, results: Family[]) {
		if (event.isComposing) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			open = true;
			if (results.length === 0) return;
			const step = event.key === 'ArrowDown' ? 1 : -1;
			const from = active === -1 && step === -1 ? 0 : active;
			active = (from + step + results.length) % results.length;
			await tick();
			document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter' && open) {
			event.preventDefault();
			const family = results[active]?.family ?? chosen;
			if (family) choose(family);
		} else if (event.key === 'Escape' && open) {
			event.preventDefault();
			open = false;
		}
	}

	function pickFiles(input: HTMLInputElement) {
		// Past the server's body limit no action runs, so only this can say why.
		tooMuch = fontFilesTooLarge([...(input.files ?? [])]);
		if (tooMuch) input.value = '';
		chosenFiles = [...(input.files ?? [])].map((file) => file.name);
		if (chosenFiles.length > 0) clearChoice();
	}

	/** The FontFace API, because a `style` element would need `unsafe-inline`. */
	let sample = $state<HTMLElement>();
	$effect(() => {
		const node = sample;
		if (!node || faces.length === 0) return;
		const family = `TypefaceSample-${uid}`;
		const loaded = faces.map((face) => {
			const { min, max } = face.weight;
			const font = new FontFace(family, `url("${face.url}")`, {
				weight: min === max ? String(min) : `${min} ${max}`,
				style: face.style
			});
			document.fonts.add(font);
			font.load().catch(() => undefined);
			return font;
		});
		node.style.setProperty('font-family', `'${family}', sans-serif`);
		return () => {
			for (const font of loaded) document.fonts.delete(font);
			node.style.removeProperty('font-family');
		};
	});

	let kept = $derived(faces.length > 1 ? faces.filter(coversRegular) : []);

	const totalTooLarge = () =>
		m.admin_branding_font_refused_total({ total: formatBytes(MAX_FONT_UPLOAD_BYTES, locale) });

	let refusalText = $derived.by(() => {
		if (tooMuch) return totalTooLarge();
		if (!refusal) return null;
		const file = refusal.file ?? '';
		switch (refusal.message) {
			case 'font-both':
				return m.admin_branding_font_refused_both();
			case 'font-not-font':
				return m.admin_branding_font_refused_not_font({ file });
			case 'font-file-too-large':
				return m.admin_branding_font_refused_file_too_large({ file, source, limit });
			case 'font-total-too-large':
				return totalTooLarge();
			case 'font-unreadable':
				return m.admin_branding_font_refused_unreadable({ file });
			case 'font-duplicate':
				return refusal.other
					? m.admin_branding_font_refused_duplicate({ file, other: refusal.other })
					: m.admin_branding_font_refused_duplicate_stored({ file });
			case 'font-too-many':
				return m.admin_branding_font_refused_too_many({ max: MAX_FONT_FACES });
			case 'font-regular':
				return refusal.field === 'fontFaces'
					? m.admin_branding_font_refused_regular_remove()
					: m.admin_branding_font_refused_regular();
			case 'font-unknown':
				return m.admin_branding_font_refused_unknown({ file });
			case 'font-unavailable':
				return m.admin_branding_font_refused_unavailable({ file });
			case 'font-too-large':
				return m.admin_branding_font_refused_too_large({ file, source, limit });
			default:
				return null;
		}
	});
</script>

{#snippet refused()}
	{#if refusalText}
		<p id={ERROR_ID} role="alert" data-testid="branding-font-error" class="text-sm text-danger">
			{refusalText}
		</p>
	{/if}
{/snippet}

<div class="grid gap-5">
	<div class="grid gap-3" data-testid="branding-font-current">
		{#if faces.length === 0}
			<p class="text-sm text-ink-muted">{m.admin_branding_font_current_none()}</p>
		{:else}
			<p class="text-sm font-medium text-ink">
				{googleFont
					? m.admin_branding_font_current_google({ family: googleFont.family })
					: m.admin_branding_font_current_upload()}
			</p>
			<div
				bind:this={sample}
				data-testid="branding-font-sample"
				class="grid gap-1 rounded-md border border-line bg-panel-muted px-4 py-3 text-ink"
			>
				<span class="text-xl leading-snug">{m.admin_branding_font_sample()}</span>
				<span class="text-base leading-snug font-bold">{m.admin_branding_font_sample()}</span>
			</div>
			<ul class="grid gap-1" data-testid="branding-font-faces">
				{#each faces as face (face.key)}
					<li
						class="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-1"
						data-testid="branding-font-face-{face.key}"
					>
						<span class="text-sm font-medium text-ink">{faceLabel(face)}</span>
						{#if face.fileName}
							<span class="min-w-0 truncate text-sm text-ink-muted">{face.fileName}</span>
						{/if}
						{#if !kept.includes(face)}
							<div class="ml-auto">
								<ConfirmAction
									action={removeAction}
									via={{ form: removeForm, name: 'face', value: face.key }}
									label={m.admin_branding_font_remove()}
									accessibleLabel={m.admin_branding_font_remove_label({ face: faceLabel(face) })}
									sentence={faces.length === 1
										? m.admin_branding_font_remove_all_confirm()
										: m.admin_branding_font_remove_confirm({ face: faceLabel(face) })}
									testId="branding-font-remove-{face.key}"
									size="sm"
								/>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
			<ConfirmAction
				action={removeAction}
				via={{ form: removeForm, name: 'face', value: 'all' }}
				label={m.admin_branding_font_remove_all()}
				sentence={m.admin_branding_font_remove_all_confirm()}
				testId="branding-font-remove-all"
				size="sm"
			/>
		{/if}
	</div>

	{#if googleFontsEnabled}
		{#await googleFonts}
			<Field label={m.admin_branding_font_google()} hint={m.admin_branding_font_google_hint()}>
				<Input
					name={hydration.done ? undefined : 'googleFamily'}
					data-testid="branding-font-google"
					placeholder={hydration.done
						? m.admin_branding_font_google_loading()
						: m.admin_branding_font_google_placeholder()}
					disabled={hydration.done}
					class="w-full"
				/>
			</Field>
		{:then list}
			{@const results = matches(list.families, typing ? query : '')}
			<Field
				label={m.admin_branding_font_google()}
				for="{uid}-google"
				hint={m.admin_branding_font_google_hint()}
			>
				<div class="relative">
					<FieldControl>
						{#snippet children(describedBy)}
							<Input
								id="{uid}-google"
								invalid={pickerRefused}
								aria-describedby={[describedBy, pickerRefused && ERROR_ID]
									.filter(Boolean)
									.join(' ') || undefined}
								name={hydration.done ? undefined : 'googleFamily'}
								data-testid="branding-font-google"
								role={hydration.done ? 'combobox' : undefined}
								aria-expanded={hydration.done ? open && results.length > 0 : undefined}
								aria-controls={hydration.done ? listId : undefined}
								aria-autocomplete={hydration.done ? 'list' : undefined}
								aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
								autocomplete="off"
								placeholder={m.admin_branding_font_google_placeholder()}
								class="w-full"
								value={query}
								oninput={(event) => typed(event.currentTarget.value, list.families)}
								onfocus={() => (open = true)}
								onblur={() => (open = false)}
								onkeydown={(event) => keydown(event, results)}
							/>
						{/snippet}
					</FieldControl>
					{#if hydration.done}
						<ul
							id={listId}
							role="listbox"
							aria-label={m.admin_branding_font_google()}
							hidden={!open}
							data-testid="branding-font-google-list"
							class="absolute inset-x-0 top-full z-20 mt-1 grid max-h-64 gap-0.5 overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-md"
						>
							{#each results as family, index (family.family)}
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<li
									id="{listId}-{index}"
									role="option"
									aria-selected={index === active}
									data-testid="branding-font-google-option"
									class="flex cursor-pointer items-baseline justify-between gap-3 rounded-md px-2.5 py-1.5 text-sm {index ===
									active
										? 'bg-accent-surface'
										: 'hover:bg-panel-muted'}"
									onmousedown={(event) => event.preventDefault()}
									onclick={() => choose(family.family)}
								>
									<span class="text-ink">{family.family}</span>
									<span class="text-ink-muted">{category(family.category)}</span>
								</li>
							{:else}
								<li class="px-2.5 py-1.5 text-sm text-ink-muted">
									{m.admin_branding_font_google_none()}
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			</Field>
			{#if chosen}
				<input type="hidden" name="googleFamily" value={chosen} />
				<div class="flex flex-wrap items-center gap-3">
					<p class="text-sm text-ink" data-testid="branding-font-google-chosen">
						{m.admin_branding_font_google_chosen({ family: chosen })}
					</p>
					<Button variant="ghost" size="sm" type="button" onclick={clearChoice}>
						{m.admin_branding_font_google_clear()}
					</Button>
				</div>
			{/if}
			{#if !list.live}
				<p class="text-sm text-ink-muted" data-testid="branding-font-google-unreachable">
					{m.admin_branding_font_google_unreachable()}
				</p>
			{/if}
			{#if pickerRefused}{@render refused()}{/if}
		{/await}
	{/if}

	<div class="grid gap-3">
		{#if !uploadOpen}
			<div>
				<Button
					type="button"
					size="sm"
					aria-expanded="false"
					data-testid="branding-font-upload-toggle"
					onclick={async () => {
						showUpload = true;
						await tick();
						fileInput?.focus();
					}}
				>
					<Upload size={14} aria-hidden="true" />
					{m.admin_branding_font_upload()}
				</Button>
			</div>
		{/if}
		<div hidden={!uploadOpen} class="grid gap-2">
			<Field
				label={m.admin_branding_font_upload()}
				for="{uid}-files"
				hint={m.admin_branding_font_upload_hint({ source, limit })}
			>
				<FileDropzone bind:this={dropzone}>
					<span>{m.admin_branding_font_upload_drop()}</span>
					<FieldControl>
						{#snippet children(describedBy)}
							<input
								bind:this={fileInput}
								id="{uid}-files"
								type="file"
								multiple
								name="fontFiles"
								data-testid="branding-font-files"
								accept={FONT_FILE_ACCEPT}
								aria-describedby={[describedBy, filesRefused && ERROR_ID]
									.filter(Boolean)
									.join(' ') || undefined}
								aria-invalid={filesRefused ? 'true' : undefined}
								onchange={(event) => pickFiles(event.currentTarget)}
								class="w-full min-w-0"
							/>
						{/snippet}
					</FieldControl>
				</FileDropzone>
			</Field>
			{#if chosenFiles.length > 0}
				<div class="text-sm text-ink" data-testid="branding-font-files-chosen">
					<span class="text-ink-muted">{m.admin_branding_font_upload_chosen()}</span>
					<ul class="mt-1 grid gap-0.5">
						{#each chosenFiles as name, index (`${index}-${name}`)}
							<li class="truncate">{name}</li>
						{/each}
					</ul>
				</div>
				{#if googleFont}
					<p class="text-sm text-ink-muted">
						{m.admin_branding_font_upload_replaces({ family: googleFont.family })}
					</p>
				{/if}
			{/if}
		</div>
	</div>

	{#if !pickerRefused}{@render refused()}{/if}

	<p class="text-sm text-ink-muted" data-testid="branding-font-licence">
		{#if googleFont && LICENCES[googleFont.licence]}
			{m.admin_branding_typeface_licence_google({
				family: googleFont.family,
				licence: LICENCES[googleFont.licence]!
			})}
		{:else}
			{m.admin_branding_typeface_licence()}
		{/if}
	</p>
</div>
