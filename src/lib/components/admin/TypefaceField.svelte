<script lang="ts">
	import { onMount, tick } from 'svelte';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Upload from '@lucide/svelte/icons/upload';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import {
		coversRegular,
		FONT_FILE_ACCEPT,
		fontFilesTooLarge,
		MAX_FONT_FACES,
		MAX_FONT_UPLOAD_BYTES
	} from '#lib/font-faces.ts';
	import { formatBytes } from '#lib/format.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The branding form's typeface: what is stored, with a sample and a remove
	 * button per face, then a Google Fonts picker, then an upload of any number
	 * of font files behind a button.
	 *
	 * The picker posts `googleFamily` only once a family is chosen, so a save
	 * that did not touch it leaves the typeface alone; the files post as
	 * `fontFiles`. Choosing one clears the other: the server refuses both at
	 * once. No preview of a Google family is drawn before it is saved, because
	 * that would mean loading it from Google, which the console's CSP refuses
	 * and should: the sample is drawn from this Trust Center's own copy.
	 *
	 * Without JavaScript the picker is a text field posting the family's name,
	 * and the upload is shown from the start.
	 */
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
		maxFontBytes,
		maxFontSourceBytes,
		locale,
		refusal,
		removeForm,
		chosen = $bindable(null)
	}: {
		faces: Face[];
		googleFont: { family: string; licence: string } | null;
		/** Off under `GOOGLE_FONTS_ENABLED=false`: no picker, and the upload is the way. */
		googleFontsEnabled: boolean;
		googleFonts: Promise<{ live: boolean; families: Family[] }>;
		maxFontBytes: number;
		maxFontSourceBytes: number;
		locale: string;
		/** The save's or a removal's refusal, when it was about the typeface. */
		refusal: {
			field: string;
			message: string;
			file?: string;
			other?: string;
		} | null;
		/** The form the remove buttons submit, by `form`. */
		removeForm: string;
		/** The Google family chosen and not yet saved; the page clears it after a save. */
		chosen?: string | null;
	} = $props();

	const uid = $props.id();
	const listId = `${uid}-families`;
	const ERROR_ID = 'branding-font-error';

	let enhanced = $state(false);
	let query = $state('');
	let open = $state(false);
	let active = $state(-1);
	let showUpload = $state(false);
	let chosenFiles = $state<string[]>([]);
	let tooMuch = $state(false);
	let fileInput = $state<HTMLInputElement>();

	onMount(() => (enhanced = true));

	let limit = $derived(formatBytes(maxFontBytes, locale));
	let source = $derived(formatBytes(maxFontSourceBytes, locale));
	// A refusal of the Google choice is said beside the picker and names it;
	// any other beside the upload.
	let pickerRefused = $derived(!tooMuch && refusal?.field === 'googleFamily');
	let filesRefused = $derived(tooMuch || refusal?.field === 'fontFiles');

	// Whether the list came from Google; until it arrives, assumed so.
	let live = $state(true);
	$effect(() => {
		let current = true;
		googleFonts.then((list) => current && (live = list.live)).catch(() => undefined);
		return () => (current = false);
	});

	// Opened by the person, or because it is the way on: no picker, a list that
	// could not be had, or a refusal about the files.
	let uploadOpen = $derived(
		!enhanced || showUpload || !googleFontsEnabled || !live || filesRefused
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

	/** "Regular 400", "Variable 200–800, italic", "Weight 450". */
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

	/** The families matching what is typed, most used first; a list, not all two thousand. */
	const SHOWN = 40;
	function matches(families: Family[], typed: string): Family[] {
		const needle = typed.trim().toLowerCase();
		const found = needle
			? families.filter((family) => family.family.toLowerCase().includes(needle))
			: families;
		return found.slice(0, SHOWN);
	}

	function choose(family: string) {
		chosen = family;
		query = family;
		open = false;
		active = -1;
		// One or the other: the files would be refused beside a family.
		tooMuch = false;
		if (fileInput) {
			fileInput.value = '';
			chosenFiles = [];
		}
	}

	// A choice the page let go of after saving it leaves the field empty
	// rather than holding the name of what is now the stored typeface.
	let previousChoice: string | null = null;
	$effect(() => {
		if (previousChoice !== null && chosen === null && query === previousChoice) query = '';
		previousChoice = chosen;
	});

	function clearChoice() {
		chosen = null;
		query = '';
	}

	function keydown(event: KeyboardEvent, results: Family[]) {
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			open = true;
			const step = event.key === 'ArrowDown' ? 1 : -1;
			active = (active + step + results.length) % results.length;
		} else if (event.key === 'Enter' && open && results[active]) {
			// Picks, rather than submitting the whole branding form.
			event.preventDefault();
			choose(results[active]!.family);
		} else if (event.key === 'Escape' && open) {
			event.preventDefault();
			open = false;
		}
	}

	function pickFiles(input: HTMLInputElement) {
		// Refused here, before it is sent: past the server's own body limit no
		// action runs, and the answer would be a bare error page.
		tooMuch = fontFilesTooLarge([...(input.files ?? [])]);
		if (tooMuch) input.value = '';
		chosenFiles = [...(input.files ?? [])].map((file) => file.name);
		if (chosenFiles.length > 0) clearChoice();
	}

	/**
	 * The sample, in this Trust Center's own copy of the stored faces, loaded
	 * through the FontFace API under a family name of its own: the console does
	 * not load the portal's stylesheet, and a `style` element would need
	 * `unsafe-inline`. `font-src 'self'` is what the files' address satisfies.
	 */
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

	// The face the body text is set in cannot go while others remain (the
	// server refuses it), so it offers no button of its own.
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
	<!-- What the portal uses now. -->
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
							<Button
								variant="ghost"
								size="sm"
								class="ml-auto"
								form={removeForm}
								name="face"
								value={face.key}
								aria-label={m.admin_branding_font_remove_label({ face: faceLabel(face) })}
								data-testid="branding-font-remove-{face.key}"
								onclick={(event) => {
									const text =
										faces.length === 1
											? m.admin_branding_font_remove_all_confirm()
											: m.admin_branding_font_remove_confirm({ face: faceLabel(face) });
									if (!confirm(text)) event.preventDefault();
								}}
							>
								<Trash2 size={14} aria-hidden="true" />
								{m.admin_branding_font_remove()}
							</Button>
						{/if}
					</li>
				{/each}
			</ul>
			<div>
				<Button
					variant="danger"
					size="sm"
					form={removeForm}
					name="face"
					value="all"
					data-testid="branding-font-remove-all"
					onclick={(event) => {
						if (!confirm(m.admin_branding_font_remove_all_confirm())) event.preventDefault();
					}}
				>
					{m.admin_branding_font_remove_all()}
				</Button>
			</div>
		{/if}
	</div>

	<!-- Google Fonts first, as the owner asked: most operators want a known
	     family, not a file hunt. -->
	{#if !googleFontsEnabled}
		<!-- No picker: this deployment does not let its server reach Google. -->
	{:else}
		{#await googleFonts}
			<Field label={m.admin_branding_font_google()} hint={m.admin_branding_font_google_hint()}>
				<Input
					name={enhanced ? undefined : 'googleFamily'}
					data-testid="branding-font-google"
					placeholder={enhanced
						? m.admin_branding_font_google_loading()
						: m.admin_branding_font_google_placeholder()}
					disabled={enhanced}
					class="w-full"
				/>
			</Field>
		{:then list}
			{@const results = matches(list.families, chosen === query ? '' : query)}
			<Field
				label={m.admin_branding_font_google()}
				for="{uid}-google"
				hint={m.admin_branding_font_google_hint()}
			>
				<div class="relative">
					<!-- An ARIA combobox once hydrated; before that a plain field that
				     posts the name typed, which the server checks against the list. -->
					<FieldControl>
						{#snippet children(describedBy)}
							<Input
								id="{uid}-google"
								invalid={pickerRefused}
								aria-describedby={[describedBy, pickerRefused && ERROR_ID]
									.filter(Boolean)
									.join(' ') || undefined}
								name={enhanced ? undefined : 'googleFamily'}
								data-testid="branding-font-google"
								role={enhanced ? 'combobox' : undefined}
								aria-expanded={enhanced ? open && results.length > 0 : undefined}
								aria-controls={enhanced ? listId : undefined}
								aria-autocomplete={enhanced ? 'list' : undefined}
								aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
								autocomplete="off"
								placeholder={m.admin_branding_font_google_placeholder()}
								class="w-full"
								value={query}
								oninput={(event) => {
									query = event.currentTarget.value;
									open = true;
									active = -1;
									if (chosen !== null && query !== chosen) chosen = null;
								}}
								onfocus={() => (open = true)}
								onblur={() => (open = false)}
								onkeydown={(event) => keydown(event, results)}
							/>
						{/snippet}
					</FieldControl>
					{#if enhanced}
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
								<!-- The keyboard picks through the combobox's `aria-activedescendant`. -->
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

	<!-- Behind a button, since most operators will not need it; shown from the
	     start without JavaScript, and opened by a refusal about the files. -->
	<div class="grid gap-3">
		{#if enhanced && !uploadOpen}
			<div>
				<Button
					type="button"
					size="sm"
					aria-expanded="false"
					data-testid="branding-font-upload-toggle"
					onclick={async () => {
						showUpload = true;
						// The button goes as the drop target comes; focus goes with it.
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
				<FileDropzone>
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
		<!-- The permission is said only of a licence known to give it; any other
		     falls back to the sentence that is true of every file. -->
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
