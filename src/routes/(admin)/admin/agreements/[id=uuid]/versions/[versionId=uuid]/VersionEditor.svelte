<script lang="ts">
	import { enhance } from '$app/forms';
	import { browser } from '$app/env';
	import { onMount } from 'svelte';
	import {
		importNotices,
		markdownElements,
		nextVersionNumber,
		STANDING_LABEL,
		versionStanding
	} from '#lib/admin/agreements.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { guarded } from '#lib/admin/submit-guard.svelte.ts';
	import { completeness, removeFormId, translatedLabels } from '#lib/admin/translated.ts';
	import AgreementBody from '#lib/components/AgreementBody.svelte';
	import AgreementVersionBadge from '#lib/components/admin/AgreementVersionBadge.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import MarkdownEditor from '#lib/components/admin/MarkdownEditor.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { endonym, languageList, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { MarkdownNotInSubset, parseAgreementBody } from '#lib/markdown/subset.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: Pick<PageProps, 'data' | 'form'> = $props();

	const formId = 'version-form';
	let dirty = $state(false);
	const uid = $props.id();
	const publishHintId = `${uid}-publish`;
	const copyHintId = `${uid}-copy`;

	const version = $derived(data.version);
	const standing = $derived(versionStanding(version, data.template.effectiveVersionNumber));
	const editable = $derived(standing === 'draft');
	const shellState = $derived(
		standing === 'in-force' ? 'published' : standing === 'draft' ? 'draft' : 'hidden'
	);

	const posted = () => (form && 'imported' in form ? (form.imported ?? null) : null);
	type Imported = NonNullable<ReturnType<typeof posted>>;

	const asPosted = posted();
	/** The imports now in the editors, unsaved. Without JavaScript the page is drawn with one. */
	let imported = $state.raw<Record<string, Imported>>(
		asPosted ? { [asPosted.locale]: asPosted } : {}
	);
	let importFailed = $state<string | null>(null);

	// svelte-ignore state_referenced_locally
	let texts = $state<Record<string, string>>({
		...data.bodies,
		...(asPosted && { [asPosted.locale]: asPosted.markdown })
	});
	let editors: Record<string, { setMarkdown: (markdown: string) => void }> = $state({});

	$effect(() => {
		if (dirty) return;
		texts = { ...data.bodies };
		imported = {};
	});

	// Before hydration `dirty` cannot see an import, and publishing would publish the saved text.
	let started = $state(false);
	const unsaved = $derived(editable && (dirty || (!started && asPosted !== null)));

	function apply(next: Imported) {
		imported = { ...imported, [next.locale]: next };
		editors[next.locale]?.setMarkdown(next.markdown);
	}

	onMount(() => {
		started = true;
		if (asPosted) apply(asPosted);
	});

	const importing = guarded(({ formData, formElement }) => async ({ result, update }) => {
		// The browser reports no change when the same file is chosen again.
		formElement.reset();
		importFailed = result.type === 'error' ? String(formData.get('locale')) : null;
		// The error page would replace the editor and all that was typed.
		if (importFailed) return;
		// An import stores nothing. Reloading would give unsaved texts a version they were not based on.
		await update({ reset: false, refreshAll: false });
		const next = result.type === 'success' ? posted() : null;
		if (next) apply(next);
	});

	type Preview = { root: ReturnType<typeof parseAgreementBody> } | { refused: string | null };

	function preview(markdown: string): Preview | null {
		if (!markdown.trim()) return null;
		try {
			return { root: parseAgreementBody(markdown) };
		} catch (cause) {
			if (cause instanceof MarkdownNotInSubset) {
				return { refused: markdownElements([cause.nodeType], data.locale) };
			}
			throw cause;
		}
	}

	// Published while somebody typed, the page must show what is stored.
	const shownTexts = $derived(editable ? texts : data.bodies);

	const missingSaved = $derived(data.locales.filter((locale) => !data.bodies[locale]?.trim()));

	const effective = $derived(data.template.effectiveVersionNumber);
	const publishedOthers = $derived(
		data.template.versions.some((entry) => entry.id !== version.id && entry.effectiveFrom)
	);

	const sentence = $derived.by(() => {
		switch (standing) {
			case 'draft':
				return m.admin_agreement_version_draft_sentence();
			case 'in-force':
				return m.admin_agreement_version_in_force_sentence();
			case 'superseded':
				return effective !== null
					? m.admin_agreement_version_superseded_sentence({ current: effective })
					: m.admin_agreement_version_incomplete_sentence({
							languages: languageList(missingSaved, data.locale)
						});
			case 'retired':
				return m.admin_agreement_version_retired_sentence();
		}
	});

	const publishSentence = $derived(
		[
			effective === null
				? m.admin_agreement_publish_sentence_first()
				: m.admin_agreement_publish_sentence_replaces({ current: effective }),
			...(publishedOthers ? [m.admin_agreement_publish_again()] : [])
		].join(' ')
	);

	const publishBlocked = $derived(
		missingSaved.length > 0
			? m.admin_agreement_publish_missing({ languages: languageList(missingSaved, data.locale) })
			: null
	);

	const fieldLabels = $derived(translatedLabels(data.locales, { body: m.admin_agreement_body() }));

	const IMPORT_REASON: Record<string, () => string> = {
		'no-file': () => m.admin_agreement_import_no_file(),
		'too-large': () => m.admin_agreement_import_too_large({ mb: data.maxUploadMb }),
		type: () => m.admin_agreement_import_type(),
		pages: () => m.admin_agreement_import_pages({ pages: data.maxPdfPages }),
		'no-text': () => m.admin_agreement_import_no_text(),
		unreadable: () => m.admin_agreement_import_unreadable(),
		published: () => m.admin_agreement_version_published_fixed()
	};

	const BODY_ERROR_ID: Record<string, string> = {
		published: 'body-published',
		'too-long': 'body-too-long'
	};

	const bodyError = $derived.by(() => {
		if (form?.field !== 'body' || form.message === 'not-removable') return null;
		const language = form.locale ? languageName(form.locale, data.locale) : '';
		switch (form.message) {
			case 'published':
				return m.admin_agreement_version_published_fixed();
			case 'too-long':
				return m.admin_agreement_body_too_long({ language });
			default: {
				const elements = markdownElements([form.message ?? ''], data.locale);
				return elements
					? m.admin_agreement_body_not_in_subset({ language, elements })
					: m.admin_agreement_body_not_in_subset_unknown({ language });
			}
		}
	});
</script>

<StaleNotice {form} />

<EditorShell
	title={m.admin_agreement_version_heading({ version: version.version })}
	state={shellState}
	stateLabel={STANDING_LABEL[standing]()}
	saving={editable}
	meta={nameOf(data.template.names, data.locale, data.defaultLocale) ?? data.template.slug}
	portalHref={null}
	{formId}
	removeTranslation={editable}
	action="?/save"
	version={version.updatedAt}
	{fieldLabels}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		{#if bodyError}
			<p
				data-testid={BODY_ERROR_ID[form?.message ?? ''] ?? 'body-not-in-subset'}
				class="text-sm text-danger"
			>
				{bodyError}
			</p>
		{/if}

		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={editable
				? {
						form: removeFormId(formId),
						sentence: (language) => m.admin_agreement_body_remove_confirm({ language }),
						stored: (locale) => !!data.bodies[locale]
					}
				: null}
			completeness={(locale) => completeness({ body: shownTexts[locale]?.trim() }, ['body'])}
		>
			{#snippet children(locale)}
				{@const shown = preview(shownTexts[locale] ?? '')}
				<div class="grid gap-4">
					{#if editable}
						<FileDropzone>
							<span class="font-medium text-ink">{m.admin_agreement_import()}</span>
							<span class="text-ink-muted">{m.admin_agreement_import_hint()}</span>
							<input
								data-testid="import-file-{locale}"
								form="import-form-{locale}"
								type="file"
								name="file"
								accept=".pdf,.docx"
								class="text-sm"
								onchange={(event) => {
									if (event.currentTarget.files?.length) {
										event.currentTarget.form?.requestSubmit();
									}
								}}
							/>
						</FileDropzone>
						<noscript>
							<Button
								data-testid="import-submit-{locale}"
								form="import-form-{locale}"
								class="justify-self-start"
							>
								{m.admin_agreement_import_submit()}
							</Button>
						</noscript>

						{#if importFailed === locale || (form?.field === 'import' && form.locale === locale)}
							<p data-testid="import-error" role="alert" class="text-sm text-danger">
								{importFailed === locale
									? m.admin_agreement_import_unanswered()
									: (IMPORT_REASON[form?.message ?? ''] ?? IMPORT_REASON.unreadable!)()}
							</p>
						{/if}
						{@const dropped = imported[locale]?.dropped ?? []}
						{#if dropped.length > 0}
							<div data-testid="import-dropped-{locale}" class="grid gap-1 text-sm text-warn">
								{#each importNotices(dropped, data.locale) as notice (notice)}
									<p>{notice}</p>
								{/each}
							</div>
						{/if}

						<Field
							label={m.admin_agreement_body()}
							error={form?.field === 'body' &&
							form.message === 'not-removable' &&
							form.locale === locale
								? m.admin_error_not_removable()
								: null}
							errorTestId="body-error-{locale}"
						>
							<!-- In the browser the field must start from the saved text, or the save bar
							     takes the import for what is saved. -->
							<MarkdownEditor
								bind:this={editors[locale]}
								name="body.{locale}"
								testId="body-{locale}"
								label="{m.admin_agreement_body()} ({endonym(locale)})"
								value={(browser ? undefined : imported[locale]?.markdown) ??
									data.bodies[locale] ??
									''}
								onchange={(markdown) => (texts[locale] = markdown)}
							/>
						</Field>
					{/if}

					<div class="rounded border border-dashed border-line p-3" data-testid="preview-{locale}">
						<h2 class="mb-2 text-sm font-medium text-ink-muted">
							{m.admin_agreement_preview()}
						</h2>
						{#if shown === null}
							<p class="text-sm text-ink-muted">{m.admin_agreement_preview_empty()}</p>
						{:else if 'root' in shown}
							<AgreementBody root={shown.root} />
						{:else}
							<p data-testid="preview-refused-{locale}" class="text-sm text-danger">
								{shown.refused
									? m.admin_agreement_preview_refused({ elements: shown.refused })
									: m.admin_agreement_preview_refused_unknown()}
							</p>
						{/if}
					</div>
				</div>
			{/snippet}
		</LocaleTabs>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<div class="grid gap-3 text-sm">
				<AgreementVersionBadge {standing} data-testid="version-status" class="justify-self-start" />
				<p data-testid="version-sentence">{sentence}</p>

				{#if standing === 'draft'}
					<div class="grid gap-2">
						<ConfirmAction
							action="?/publish"
							testId="version-publish"
							tone="primary"
							label={m.admin_agreement_publish()}
							sentence={m.admin_agreement_publish_confirm({
								version: version.version,
								sentence: publishSentence
							})}
							disabled={unsaved || !!publishBlocked}
							describedBy={publishHintId}
							fields={versionField}
						/>
						{#if publishBlocked}
							<p id={publishHintId} data-testid="version-incomplete" class="text-ink-muted">
								{publishBlocked}
							</p>
						{:else if unsaved}
							<p id={publishHintId} class="text-ink-muted">{m.admin_publish_save_first()}</p>
						{/if}
					</div>
				{/if}

				{#if form?.field === 'publish'}
					{#if form.message === 'incomplete'}
						<p data-testid="version-incomplete-refused" class="text-danger">
							{m.admin_agreement_version_incomplete()}
						</p>
					{:else if form.message === 'already-published'}
						<p data-testid="version-already-published" class="text-danger">
							{m.admin_agreement_version_already_published()}
						</p>
					{/if}
				{/if}

				{#if version.effectiveFrom && !version.retiredAt}
					<div class="grid gap-2">
						<p class="text-ink-muted">
							{standing === 'superseded' && effective !== null
								? m.admin_agreement_version_retire_hint_superseded({ current: effective })
								: m.admin_agreement_version_retire_hint()}
						</p>
						<ConfirmAction
							action="?/retire"
							testId="version-retire"
							label={m.admin_agreement_version_retire()}
							sentence={m.admin_agreement_version_retire_confirm({ version: version.version })}
							fields={versionField}
						/>
					</div>
				{/if}

				<ConfirmAction
					action={`${localizePath(`/admin/agreements/${data.template.id}`, data.locale)}?/createVersion`}
					testId="version-copy"
					tone="neutral"
					label={m.admin_agreement_new_version_from_this()}
					sentence={m.admin_agreement_new_version_copy_confirm({
						version: nextVersionNumber(data.template.versions),
						from: version.version
					})}
					disabled={unsaved}
					describedBy={publishBlocked ? copyHintId : publishHintId}
				>
					{#snippet fields()}
						<input type="hidden" name="copyFrom" value={version.id} />
					{/snippet}
				</ConfirmAction>

				{#if unsaved && publishBlocked}
					<p id={copyHintId} data-testid="version-copy-hint" class="text-ink-muted">
						{m.admin_publish_save_first()}
					</p>
				{/if}

				{#if form?.field === 'retire' && form.message === 'not-published'}
					<p data-testid="version-retire-not-published" class="text-danger">
						{m.admin_agreement_version_retire_not_published()}
					</p>
				{/if}
			</div>
		</Panel>

		<HistoryPanel
			entries={data.history}
			subject={{ type: 'nda_template_version', id: version.id }}
		/>
	{/snippet}
</EditorShell>

{#snippet versionField()}
	<input type="hidden" name="expectedUpdatedAt" value={version.updatedAt.toISOString()} />
{/snippet}

<!-- Outside the save form, since forms cannot nest: the controls join by `form=`, so this id
     must differ from every other element's, the file input's included. -->
{#if editable}
	{#each data.locales as locale (locale)}
		<form
			id="import-form-{locale}"
			method="POST"
			action="?/import"
			enctype="multipart/form-data"
			use:enhance={importing}
		>
			<input type="hidden" name="locale" value={locale} />
		</form>
	{/each}
{/if}
