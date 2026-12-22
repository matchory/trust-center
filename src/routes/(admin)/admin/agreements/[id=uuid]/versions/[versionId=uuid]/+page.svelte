<script lang="ts">
	import { enhance } from '$app/forms';
	import { browser } from '$app/env';
	import { onMount, untrack } from 'svelte';
	import { markdownElements, versionStanding } from '#lib/admin/agreements.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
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
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { MarkdownNotInSubset, parseAgreementBody } from '#lib/markdown/subset.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'version-form';
	let dirty = $state(false);
	const publishHintId = $props.id();

	const version = $derived(data.version);
	const standing = $derived(versionStanding(version, data.template.effectiveVersionNumber));
	// Only a draft's text is written here (spec "What the save bar does not
	// cover"): a published one is what requesters are, or were, asked to sign.
	const editable = $derived(standing === 'draft');
	// The header chip says the version's own standing, in its own words.
	// Published but not in force, retired included, keeps the tone and glyph
	// of a published item nobody is shown.
	const shellState = $derived(
		standing === 'in-force' ? 'published' : standing === 'draft' ? 'draft' : 'hidden'
	);
	const STANDING_LABEL = {
		draft: () => m.admin_agreement_draft(),
		'in-force': () => m.admin_agreement_in_force(),
		superseded: () => m.admin_agreement_not_in_force(),
		retired: () => m.admin_agreement_retired()
	};

	// What is in each editor now, for the live preview and the tab's state.
	// Seeded from the saved text; the editor reports every change after that.
	// svelte-ignore state_referenced_locally
	let texts = $state<Record<string, string>>({ ...data.bodies, ...importedText() });

	/**
	 * An import answered without a script, or before the page started: the server
	 * draws it into the field and the preview.
	 */
	function importedText(): Record<string, string> {
		const answer = form && 'imported' in form ? form.imported : null;
		return answer ? { [answer.locale]: answer.markdown } : {};
	}

	// One handle per locale so an import result can be pushed into the right
	// editor. `bind:this` on a keyed each is how a parent reaches a child
	// instance in runes mode; the record is state so the binding survives a
	// form action's data invalidation.
	let editors: Record<string, { setMarkdown: (markdown: string) => void }> = $state({});

	const imported = $derived(form && 'imported' in form ? (form.imported ?? null) : null);

	// Each import is applied once, when its answer arrives. The editors are read
	// untracked: a discard draws new ones, and following them put the import
	// back into an editor the save bar had just taken as saved.
	let applied: object | null = null;
	$effect(() => {
		if (!imported || imported === applied) return;
		applied = imported;
		untrack(() => editors[imported.locale]?.setMarkdown(imported.markdown));
	});

	// Until the page has started, nothing can compare the import with what is
	// saved, so it counts as unsaved: publishing would publish the saved text.
	let started = $state(false);
	onMount(() => (started = true));
	const unsaved = $derived(dirty || (!started && imported !== null));

	// The import whose text was since saved or discarded: what it left out is
	// about a text no longer waiting in the editor.
	let settled = $state.raw<object | null>(null);

	// After a save or a discard the editors hold the saved text again.
	let wasDirty = false;
	$effect(() => {
		if (wasDirty && !dirty) {
			texts = { ...data.bodies };
			settled = untrack(() => imported);
		}
		wasDirty = dirty;
	});

	type Preview = { root: ReturnType<typeof parseAgreementBody> } | { refused: string | null };

	/**
	 * The text as a requester would get it, parsed by the same function the save
	 * runs: an element the save would refuse is named here first.
	 */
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

	const completenessFor = (locale: string) => ({
		missing: (texts[locale] ?? '').trim() ? 0 : 1,
		total: 1
	});

	// Publishing needs a saved text in every language (`publishVersion`).
	const missingSaved = $derived(data.locales.filter((locale) => !data.bodies[locale]?.trim()));

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	const effective = $derived(data.template.effectiveVersionNumber);
	// Versions are numbered after the highest so far (`createVersion`).
	const nextVersion = $derived(
		Math.max(0, ...data.template.versions.map((entry) => entry.version)) + 1
	);

	const sentence = $derived.by(() => {
		switch (standing) {
			case 'draft':
				return m.admin_agreement_version_draft_sentence();
			case 'in-force':
				return version.firstAcceptedAt
					? m.admin_agreement_version_in_force_accepted()
					: m.admin_agreement_version_in_force_sentence();
			case 'superseded':
				// Published and unretired but not in force: either a newer complete
				// version is, or none is and this one lacks a language (a complete
				// one would then be in force itself).
				return effective !== null
					? m.admin_agreement_version_superseded_sentence({ current: effective })
					: m.admin_agreement_version_incomplete_sentence({
							languages: languages(data.locales.filter((locale) => !data.bodies[locale]?.trim()))
						});
			case 'retired':
				return m.admin_agreement_version_retired_sentence();
		}
	});

	// The newest publication of a complete version is the one in force
	// (`versionInForce`), so publishing always puts this one in force.
	const publishSentence = $derived(
		effective === null
			? m.admin_agreement_publish_sentence_first()
			: m.admin_agreement_publish_sentence_replaces({ current: effective })
	);

	const publishBlocked = $derived(
		missingSaved.length > 0
			? m.admin_agreement_publish_missing({ languages: languages(missingSaved) })
			: null
	);

	const fieldLabels = $derived(
		Object.fromEntries(
			data.locales.map((locale) => [
				`body.${locale}`,
				`${m.admin_agreement_body()} (${endonym(locale)})`
			])
		)
	);

	const IMPORT_REASON: Record<string, () => string> = {
		'no-file': () => m.admin_agreement_import_no_file(),
		'too-large': () => m.admin_agreement_import_too_large({ mb: data.maxUploadMb }),
		type: () => m.admin_agreement_import_type(),
		pages: () => m.admin_agreement_import_pages({ pages: data.maxPdfPages }),
		'no-text': () => m.admin_agreement_import_no_text(),
		unreadable: () => m.admin_agreement_import_unreadable(),
		published: () => m.admin_agreement_version_published_fixed()
	};

	const bodyError = $derived.by(() => {
		// An emptied text is said on the text itself, below.
		if (form?.field !== 'body' || form.message === 'not-removable') return null;
		const language = form.locale ? languageName(form.locale, data.locale) : '';
		switch (form.message) {
			case 'immutable':
				return m.admin_agreement_version_immutable();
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

<!-- Any of the page's forms refused because the version changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={m.admin_agreement_version_heading({ version: version.version })}
	state={shellState}
	stateLabel={STANDING_LABEL[standing]()}
	saving={editable}
	meta={nameOf(data.template.names, data.locale, data.defaultLocale) ?? data.template.slug}
	portalHref={null}
	{formId}
	{fieldLabels}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<input type="hidden" name="expectedUpdatedAt" value={version.updatedAt.toISOString()} />

			{#if bodyError}
				<p
					data-testid={form?.message === 'too-long' ? 'body-too-long' : 'body-not-in-subset'}
					class="text-sm text-danger"
				>
					{bodyError}
				</p>
			{/if}

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
			>
				{#snippet children(locale)}
					{@const shown = preview(texts[locale] ?? '')}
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
										// With JavaScript a chosen or dropped file imports at once; the
										// button below is the way without it.
										if (event.currentTarget.files?.length) {
											event.currentTarget.form?.requestSubmit();
										}
									}}
								/>
							</FileDropzone>
							<!-- With JavaScript choosing the file imports it; the button is the
							     way without. -->
							<noscript>
								<Button
									data-testid="import-submit-{locale}"
									form="import-form-{locale}"
									class="justify-self-start"
								>
									{m.admin_agreement_import_submit()}
								</Button>
							</noscript>

							{#if form?.field === 'import' && form?.locale === locale}
								<p data-testid="import-error" class="text-sm text-danger">
									{(IMPORT_REASON[form.message ?? ''] ?? IMPORT_REASON.unreadable!)()}
								</p>
							{/if}
							{#if imported && imported !== settled && imported.locale === locale && imported.dropped.length > 0}
								<p data-testid="import-dropped-{locale}" class="text-sm text-warn">
									{m.admin_agreement_import_dropped({
										elements:
											markdownElements(imported.dropped, data.locale) ??
											m.admin_agreement_import_dropped_unknown()
									})}
								</p>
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
								<!-- The import is the server's to draw. In the browser the field starts
								     from the saved text and the effect above applies it, or the save
								     bar would take the import for what is saved. -->
								<MarkdownEditor
									bind:this={editors[locale]}
									name="body.{locale}"
									testId="body-{locale}"
									label="{m.admin_agreement_body()} ({endonym(locale)})"
									value={(browser ? undefined : importedText()[locale]) ??
										data.bodies[locale] ??
										''}
									onchange={(markdown) => (texts[locale] = markdown)}
								/>
							</Field>
						{/if}

						<div
							class="rounded border border-dashed border-line p-3"
							data-testid="preview-{locale}"
						>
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
		</form>
	{/snippet}

	{#snippet rail()}
		<!-- In place of the publish panel: publishing and retiring are this
		     version's own actions, each with its confirmation, because requesters
		     sign the published text (spec "Agreement versions"). -->
		<Panel title={m.admin_rail_publishing()}>
			<div class="grid gap-3 text-sm">
				<AgreementVersionBadge {standing} data-testid="version-status" class="justify-self-start" />
				<p data-testid="version-sentence">{sentence}</p>

				{#if standing === 'draft'}
					<div class="grid gap-2">
						<p class="text-ink-muted">{publishSentence}</p>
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
						>
							{#snippet fields()}
								<input
									type="hidden"
									name="expectedUpdatedAt"
									value={version.updatedAt.toISOString()}
								/>
							{/snippet}
						</ConfirmAction>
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
						<p class="text-ink-muted">{m.admin_agreement_version_retire_hint()}</p>
						<ConfirmAction
							action="?/retire"
							testId="version-retire"
							label={m.admin_agreement_version_retire()}
							sentence={m.admin_agreement_version_retire_confirm({ version: version.version })}
						>
							{#snippet fields()}
								<input
									type="hidden"
									name="expectedUpdatedAt"
									value={version.updatedAt.toISOString()}
								/>
							{/snippet}
						</ConfirmAction>
					</div>
				{/if}

				<!-- A new draft starting from this version's text, posted to the
				     agreement's own action; not while this text has unsaved edits,
				     which the new draft would not carry. -->
				<ConfirmAction
					action={`${localizePath(`/admin/agreements/${data.template.id}`, data.locale)}?/createVersion`}
					testId="version-copy"
					tone="neutral"
					label={m.admin_agreement_new_version_from_this()}
					sentence={m.admin_agreement_new_version_copy_confirm({
						version: nextVersion,
						from: version.version
					})}
					disabled={unsaved}
				>
					{#snippet fields()}
						<input type="hidden" name="copyFrom" value={version.id} />
					{/snippet}
				</ConfirmAction>

				{#if form?.field === 'retire' && form.message === 'not-published'}
					<p data-testid="version-retire-not-published" class="text-danger">
						{m.admin_agreement_version_retire_not_published()}
					</p>
				{/if}
			</div>
		</Panel>

		<HistoryPanel
			entries={data.history}
			allHref={`${localizePath('/admin/audit', data.locale)}?subjectType=nda_template_version&subjectId=${version.id}`}
			locale={data.locale}
		/>
	{/snippet}
</EditorShell>

<!--
	One bare form per locale for the import controls to post to. They cannot sit
	inside the save form — nested forms are invalid HTML and the browser drops
	the inner one — so the controls reach them by `form=` instead. Its id is not
	the file input's: `form=` resolves against every element id, so a form
	sharing an id with the input would silently associate the button with
	nothing, and the button would do nothing at all when clicked.
-->
{#if editable}
	{#each data.locales as locale (locale)}
		<form
			id="import-form-{locale}"
			method="POST"
			action="?/import"
			enctype="multipart/form-data"
			use:enhance={guardSubmit}
		>
			<input type="hidden" name="locale" value={locale} />
		</form>
	{/each}
{/if}
