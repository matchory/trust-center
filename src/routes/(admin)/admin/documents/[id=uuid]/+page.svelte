<script lang="ts">
	import { enhance } from '$app/forms';
	import { documentShownIn, documentState } from '#lib/admin/documents.ts';
	import { textError, translationError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { filledLocales, readableSentence } from '#lib/admin/publishing.ts';
	import { guarded } from '#lib/admin/submit-guard.svelte.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import ReviewPanel from '#lib/components/admin/editor/ReviewPanel.svelte';
	import SegmentedChoice from '#lib/components/admin/editor/SegmentedChoice.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { DOCUMENT_TIERS } from '#lib/content-types.ts';
	import { formatBytes, formatDate } from '#lib/format.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'document-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.document.translations.find((translation) => translation.locale === locale) ?? null;

	const filesFor = (locale: string) => data.document.files.filter((file) => file.locale === locale);

	type File = (typeof data.document.files)[number];

	const fileMeta = (file: File) =>
		[
			m.admin_document_file_version({ version: file.version }),
			formatBytes(file.sizeBytes, data.locale),
			...(file.pageCount === null ? [] : [m.admin_file_pages({ count: file.pageCount })])
		].join(', ');

	const published = $derived(data.document.status === 'published');
	const contentState = $derived(documentState(data.document.status, data.shownIn));

	const pinned = $derived(data.document.pinPosition !== null);

	let typed = $state<Record<string, Record<string, string>>>({});
	let pickedCategory = $state<string | null>(null);
	$effect(() => {
		if (dirty) return;
		typed = {};
		pickedCategory = null;
	});
	const liveAfterSave = $derived.by(() => {
		const categoryId = pickedCategory ?? data.document.categoryId;
		const category = data.categories.find((row) => row.id === categoryId);
		const titled = [
			...data.document.translations.map((translation) => translation.locale),
			...filledLocales(typed, ['title'])
		];
		return (
			published &&
			documentShownIn(titled, Object.keys(category?.names ?? {}), data.locales, data.defaultLocale)
				.length > 0
		);
	});

	const sentence = $derived.by(() => {
		const parts = published
			? [
					readableSentence(data.shownIn, data, {
						none: m.admin_document_not_shown,
						some: m.admin_document_live_partly,
						all: m.admin_document_live
					})
				]
			: [
					data.document.status === 'archived'
						? m.admin_document_archived()
						: m.admin_document_draft(),
					readableSentence(data.shownIn, data, {
						none: m.admin_document_would_show_none,
						some: m.admin_document_would_show_partly,
						all: () => m.admin_document_would_show()
					})
				];
		if (pinned) {
			parts.push(
				!published
					? m.admin_document_home_unpublished()
					: data.shownIn.length === 0
						? m.admin_document_home_not_shown()
						: m.admin_document_home_pinned()
			);
		}
		return parts.join(' ');
	});

	const categoryName = $derived.by(() => {
		const category = data.categories.find((row) => row.id === data.document.categoryId);
		if (!category) return null;
		return nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug;
	});

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		categoryId: m.admin_category(),
		tier: m.admin_tier(),
		groupIds: m.admin_document_groups(),
		ownerStaffId: m.admin_owner(),
		reviewIntervalDays: m.admin_review_interval(),
		...translatedLabels(data.locales, { title: m.admin_title(), summary: m.admin_summary() })
	});

	const deleteText = $derived(
		(pinned ? m.admin_document_delete_confirm_pinned : m.admin_document_delete_confirm)({
			name: data.breadcrumb
		})
	);

	const takedownNote = $derived(
		data.liveGrantCount === 0
			? m.admin_document_takedown_unpublish_body_none({ seconds: PORTAL_CACHE_SECONDS })
			: m.admin_document_takedown_unpublish_body({
					count: data.liveGrantCount,
					seconds: PORTAL_CACHE_SECONDS
				})
	);

	const groupNames = $derived(
		Object.fromEntries(
			data.groups.map((group) => [
				group.id,
				nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug
			])
		)
	);

	const fileDeleteText = (file: File) =>
		(published && file.isCurrent
			? m.admin_document_file_delete_confirm_live
			: m.admin_document_file_delete_confirm)({ name: file.filename, version: file.version });

	let uploadProblem = $state<{ locale: string; tooLarge: boolean } | null>(null);
	const uploading = guarded(({ formData }) => async ({ result, update }) => {
		uploadProblem = null;
		const status = result.type === 'error' ? (result.status ?? result.error.status) : 0;
		// The error page would replace the editor and all that was typed.
		if (status === 413 || status >= 500) {
			uploadProblem = { locale: String(formData.get('locale')), tooLarge: status === 413 };
		} else await update();
	});

	const UPLOAD_REASON: Record<string, () => string> = {
		'no-file': () => m.admin_agreement_import_no_file(),
		'too-large': () => m.admin_agreement_import_too_large({ mb: data.maxUploadMb }),
		type: () => m.admin_document_upload_type(),
		pages: () => m.admin_agreement_import_pages({ pages: data.maxPdfPages }),
		unreadable: () => m.admin_agreement_import_unreadable(),
		filename: () => m.admin_document_upload_filename(),
		dates: () => m.admin_document_upload_dates()
	};
</script>

<!-- An upload or removal moves the document's version, which would make unsaved edits stale. -->
{#snippet filePanel(locale: string)}
	{@const language = languageName(locale, data.locale)}
	<Panel title={m.admin_document_file_title({ language })}>
		<ul class="mb-4 divide-y divide-line text-sm" data-testid="document-files-{locale}">
			{#each filesFor(locale) as file (file.id)}
				<li class="flex flex-wrap items-center gap-3 py-2">
					{#if file.hasThumbnail}
						{@const preview = localizePath(
							`/admin/documents/${data.document.id}/files/${file.id}/thumbnail`,
							data.locale
						)}
						<a
							href={preview}
							target="_blank"
							rel="noopener"
							aria-label={m.admin_document_file_preview({ name: file.filename })}
							data-testid="file-thumbnail-{file.id}"
						>
							<img
								src={preview}
								alt=""
								width="48"
								height="68"
								loading="lazy"
								class="h-17 w-12 rounded-sm border border-line object-cover object-top"
							/>
						</a>
					{/if}
					<span class="font-mono">{file.filename}</span>
					<span class="text-ink-muted">{fileMeta(file)}</span>
					{#if file.validUntil}
						<span class="text-ink-muted">
							{m.documents_valid_until({ date: formatDate(file.validUntil, data.locale) })}
						</span>
					{/if}
					{#if file.isCurrent}<Badge tone="ok">{m.documents_status_current()}</Badge>{/if}

					<div class="ml-auto">
						<ConfirmAction
							action="?/deleteFile"
							size="sm"
							testId="file-delete-{file.id}"
							label={m.admin_delete()}
							sentence={fileDeleteText(file)}
							disabled={dirty}
						>
							{#snippet fields()}
								<input type="hidden" name="fileId" value={file.id} />
							{/snippet}
						</ConfirmAction>
					</div>
				</li>
			{:else}
				<li class="py-2 text-ink-muted">{m.admin_document_no_file({ language })}</li>
			{/each}
		</ul>

		<form
			method="POST"
			action="?/uploadFile"
			enctype="multipart/form-data"
			use:enhance={uploading}
			class="grid gap-3 sm:grid-cols-4 sm:items-end"
		>
			<input type="hidden" name="locale" value={locale} />

			<FileDropzone class="sm:col-span-2">
				<span>{m.admin_file_drop()}</span>
				<input
					data-testid="file-input-{locale}"
					type="file"
					name="file"
					accept="application/pdf"
					required
				/>
			</FileDropzone>

			<Field label={m.admin_valid_from()}>
				<Input type="date" name="validFrom" />
			</Field>

			<Field label={m.admin_valid_until()}>
				<Input type="date" name="validUntil" />
			</Field>

			{#if uploadProblem?.locale === locale || (form?.field === 'file' && form.locale === locale)}
				<p role="alert" data-testid="file-refused" class="text-sm text-danger sm:col-span-4">
					{uploadProblem?.locale === locale
						? uploadProblem.tooLarge
							? m.admin_document_upload_too_large()
							: m.admin_document_upload_unanswered()
						: (UPLOAD_REASON[form?.message ?? ''] ?? UPLOAD_REASON.unreadable!)()}
				</p>
			{/if}

			<div class="grid gap-1 sm:col-span-4">
				<Button
					variant="secondary"
					data-testid="file-upload-{locale}"
					class="justify-self-start"
					disabled={dirty}
				>
					{m.admin_upload()}
				</Button>
				<p class="text-sm text-ink-muted" data-testid="file-upload-note-{locale}">
					{dirty
						? m.admin_publish_save_first()
						: published
							? m.admin_document_upload_note_live()
							: m.admin_document_upload_note()}
				</p>
			</div>
		</form>
	</Panel>
{/snippet}

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={categoryName}
	portalHref={data.portalHref}
	{formId}
	removeTranslation
	action="?/save"
	version={data.document.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form?.field === 'file' ? null : form}
			removal={removalOf(formId, data.breadcrumb)}
			completeness={(locale) => completeness(translationFor(locale), ['title'])}
		>
			{#snippet children(locale)}
				<div class="grid gap-3">
					<Field label={m.admin_title()} error={translationError(form, 'title', locale)}>
						<Input
							data-testid="translation-title-{locale}"
							name="title.{locale}"
							maxlength={TRANSLATION_MAX}
							value={translationFor(locale)?.title ?? ''}
							oninput={(event) => (typed[locale] = { title: event.currentTarget.value })}
						/>
					</Field>

					<Field
						label={m.admin_summary()}
						error={form?.locale === locale
							? textError(form, 'summary', { max: TRANSLATION_MAX, required: false })
							: null}
					>
						<Textarea
							data-testid="translation-summary-{locale}"
							name="summary.{locale}"
							rows={3}
							maxlength={TRANSLATION_MAX}
							value={translationFor(locale)?.summary ?? ''}
						/>
					</Field>
				</div>
			{/snippet}
		</LocaleTabs>
	{/snippet}

	{#snippet below()}
		{#each data.locales as locale (locale)}
			{@render filePanel(locale)}
		{/each}
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!published}
			disabled={dirty}
			label={published ? m.admin_document_unpublish() : null}
			note={published ? takedownNote : null}
			expectedUpdatedAt={data.document.updatedAt.toISOString()}
		/>

		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_category()}
					error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
				>
					<Select
						name="categoryId"
						form={formId}
						data-testid="document-category"
						onchange={(event) => (pickedCategory = event.currentTarget.value)}
					>
						{#each data.categories as category (category.id)}
							<option value={category.id} selected={category.id === data.document.categoryId}>
								{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
							</option>
						{/each}
					</Select>
				</Field>

				<SegmentedChoice
					legend={m.admin_tier()}
					name="tier"
					options={DOCUMENT_TIERS.map((tier) => ({ value: tier, label: tierLabel(tier, 'list') }))}
					value={data.document.tier}
					{formId}
					testIdPrefix="document-tier"
				/>

				<fieldset class="grid gap-1">
					<legend class="mb-1 text-sm font-medium text-ink">{m.admin_document_groups()}</legend>
					{#each data.groups as group (group.id)}
						<label class="flex items-center gap-2 text-sm">
							<input
								data-testid="document-group-{group.slug}"
								type="checkbox"
								name="groupIds"
								value={group.id}
								form={formId}
								defaultChecked={data.groupIds.includes(group.id)}
							/>
							{groupNames[group.id]}
						</label>
					{:else}
						<p class="text-sm text-ink-muted">
							{m.admin_document_groups_none()}
							<a href={localizePath('/admin/groups', data.locale)} class="text-accent underline">
								{m.admin_document_groups_manage()}
							</a>
						</p>
					{/each}
					{#if form?.field === 'groupIds'}
						<p class="text-sm text-danger">{m.admin_error_missing_group()}</p>
					{/if}
				</fieldset>
			</div>
		</Panel>

		<Panel title={m.admin_document_visibility()}>
			<div data-testid="document-visibility" class="grid gap-2 text-sm">
				{#if !published}
					<p class="text-warn">{m.admin_document_visibility_unpublished()}</p>
				{/if}
				{#if data.document.tier === 'public'}
					<p>{m.admin_document_visibility_public()}</p>
				{:else}
					<ScopeSummary
						tiers={[data.document.tier]}
						groupIds={data.groupIds}
						documentCount={0}
						{groupNames}
					/>
					<p class="text-ink-muted">
						{m.admin_document_live_grants({ count: data.liveGrantCount })}
					</p>
				{/if}
			</div>
		</Panel>

		<ReviewPanel
			item={data.document}
			owners={data.owners}
			{formId}
			testId="document"
			ownerHint={data.mailOff ? null : m.admin_owner_expiry_hint()}
			locale={data.locale}
			{dirty}
			{form}
		/>

		<AddressPanel url={data.address} value={data.document.slug} {form} {published} {formId} />

		<HistoryPanel entries={data.history} subject={{ type: 'document', id: data.document.id }} />

		{#if published}
			<p class="text-sm text-ink-muted" data-testid="document-delete-blocked">
				{m.admin_document_takedown_delete_blocked()}
			</p>
		{:else}
			<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
		{/if}
	{/snippet}
</EditorShell>
