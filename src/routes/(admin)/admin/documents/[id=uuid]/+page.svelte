<script lang="ts">
	import { enhance } from '$app/forms';
	import { documentState } from '#lib/admin/documents.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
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
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'document-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.document.translations.find((translation) => translation.locale === locale) ?? null;

	// `title` only: the summary is optional (the column is nullable), so a
	// locale left without one is complete, not one field short.
	const completenessFor = (locale: string) => ({
		missing: translationFor(locale)?.title ? 0 : 1,
		total: 1
	});

	const filesFor = (locale: string) => data.document.files.filter((file) => file.locale === locale);

	type File = (typeof data.document.files)[number];

	// Version, size and, where it was counted, pages: one line of facts,
	// separated by commas. A null count is a file stored before counts were,
	// and "0 pages" would read as an empty PDF.
	const fileMeta = (file: File) =>
		[
			m.admin_document_file_version({ version: file.version }),
			formatBytes(file.sizeBytes, data.locale),
			...(file.pageCount === null ? [] : [m.admin_file_pages({ count: file.pageCount })])
		].join(', ');

	const published = $derived(data.document.status === 'published');
	const contentState = $derived(documentState(data.document.status, data.shownIn));

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	// What the state is, what publishing would show where, and the home page.
	// Each part holds only for the case it is chosen in: the portal lists a
	// document where its title and its category's name can be read
	// (`documentShownIn`), and the home page takes its pins from that list.
	const sentence = $derived.by(() => {
		const language = languageName(data.defaultLocale, data.locale);
		const everywhere = data.shownIn.length === data.locales.length;
		const nowhere = data.shownIn.length === 0;
		const shownLanguages = languages(data.shownIn);
		const parts: string[] = [];
		if (published) {
			parts.push(
				nowhere
					? m.admin_document_not_shown({ language })
					: everywhere
						? m.admin_document_live({ seconds: PORTAL_CACHE_SECONDS })
						: m.admin_document_live_partly({ languages: shownLanguages, language })
			);
		} else {
			parts.push(
				data.document.status === 'archived' ? m.admin_document_archived() : m.admin_document_draft()
			);
			parts.push(
				nowhere
					? m.admin_document_would_show_none({ language })
					: everywhere
						? m.admin_document_would_show()
						: m.admin_document_would_show_partly({ languages: shownLanguages, language })
			);
		}
		if (data.homePlace !== null) {
			parts.push(
				!published
					? m.admin_document_home_unpublished()
					: nowhere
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
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`title.${locale}`, `${m.admin_title()} (${endonym(locale)})`],
				[`summary.${locale}`, `${m.admin_summary()} (${endonym(locale)})`]
			])
		)
	});

	const deleteText = $derived(
		(data.homePlace !== null
			? m.admin_document_delete_confirm_pinned
			: m.admin_document_delete_confirm)({ name: data.breadcrumb })
	);

	const takedownNote = $derived(
		data.liveGrantCount === 0
			? m.admin_document_takedown_unpublish_body_none({ seconds: PORTAL_CACHE_SECONDS })
			: m.admin_document_takedown_unpublish_body({
					count: data.liveGrantCount,
					seconds: PORTAL_CACHE_SECONDS
				})
	);

	/** Why a translated field was refused, under its own language only. */
	const translationError = (locale: string, field: 'title' | 'summary') =>
		form?.locale === locale
			? textError(form, field, { max: TRANSLATION_MAX, required: field === 'title' })
			: null;

	const groupNames = $derived(
		Object.fromEntries(
			data.groups.map((group) => [
				group.id,
				nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug
			])
		)
	);

	/** What deleting a file takes away, by whether visitors can download it. */
	const fileDeleteText = (file: File) =>
		(published && file.isCurrent
			? m.admin_document_file_delete_confirm_live
			: m.admin_document_file_delete_confirm)({ name: file.filename, version: file.version });

	// Why an upload was refused: the reason is the route's, the words are here.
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

<!-- Files are not part of the save bar (spec "What the save bar does not
     cover"): an upload or a removal happens at once, in a form of its own,
     with its own words beside it. Both move the document's version, so they
     wait while the form has unsaved changes, which would then be stale. -->
{#snippet filePanel(locale: string)}
	{@const language = languageName(locale, data.locale)}
	<Panel title={m.admin_document_file_title({ language })}>
		<ul class="mb-4 divide-y divide-line text-sm" data-testid="document-files-{locale}">
			{#each filesFor(locale) as file (file.id)}
				<li class="flex flex-wrap items-center gap-3 py-2">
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
			use:enhance={guardSubmit}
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

			{#if form?.field === 'file' && form?.locale === locale}
				<p role="alert" data-testid="file-refused" class="text-sm text-danger sm:col-span-4">
					{(UPLOAD_REASON[form.message ?? ''] ?? UPLOAD_REASON.unreadable!)()}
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

<!-- Any of the editor's forms refused because the document changed since
     this page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={categoryName}
	portalHref={data.portalHref}
	{formId}
	{fieldLabels}
	saveLabel={published && data.shownIn.length > 0
		? m.admin_save_and_publish_live()
		: m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
			>
				{#snippet children(locale)}
					<div class="grid gap-3">
						<Field label={m.admin_title()} error={translationError(locale, 'title')}>
							<Input
								data-testid="translation-title-{locale}"
								name="title.{locale}"
								maxlength={TRANSLATION_MAX}
								value={translationFor(locale)?.title ?? ''}
							/>
						</Field>

						<Field label={m.admin_summary()} error={translationError(locale, 'summary')}>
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
		</form>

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

		<!-- Outside the form element, which cannot hold the rail's own forms; the
		     fields join it by their `form` attribute. -->
		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<!-- The one way this fails: the category was deleted after the page
				     loaded, and the operation names the field (`foreignKeyFields`). -->
				<Field
					label={m.admin_category()}
					error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
				>
					<Select name="categoryId" form={formId} data-testid="document-category">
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
								checked={data.groupIds.includes(group.id)}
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
					<!-- Reachability needs both tier and status: an unpublished
					     document's scope below is not wrong, only not yet in effect. -->
					<p class="text-warn">{m.admin_document_visibility_unpublished()}</p>
				{/if}
				{#if data.document.tier === 'public'}
					<!-- No grant gates a public document, so a scope summary would read
					     as a restriction that is not there. -->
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

		<AddressPanel url={data.address} value={data.document.slug} {form} {published} {formId} />

		<HistoryPanel
			entries={data.history}
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=document&subjectId=${data.document.id}`
				: null}
			locale={data.locale}
		/>

		<!-- The ladder `DOC-TAKEDOWN-IS-DELETE`: a published document is taken
		     down first, which is reversible, and only then can it be deleted,
		     which destroys every stored file. -->
		{#if published}
			<p class="text-sm text-ink-muted" data-testid="document-delete-blocked">
				{m.admin_document_takedown_delete_blocked()}
			</p>
		{:else}
			<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
		{/if}
	{/snippet}
</EditorShell>
