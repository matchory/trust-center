<script lang="ts">
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import SlugField from '#lib/components/admin/SlugField.svelte';
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import AuditActionName from '#lib/components/admin/AuditActionName.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import ScopeSummary from '#lib/components/admin/ScopeSummary.svelte';
	import { DOCUMENT_TIERS } from '#lib/content-types.ts';
	import { formatBytes, formatDate, formatDateTime } from '#lib/format.ts';
	import { DOCUMENT_STATUS_TONE, documentStatusLabel } from '#lib/admin/words.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import { guardSubmit, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.document.translations.find((translation) => translation.locale === locale) ?? null;

	let documentTitle = $derived(
		translationFor(data.locale)?.title ??
			translationFor(data.defaultLocale)?.title ??
			data.document.slug
	);

	let subline = $derived(
		[
			data.document.slug,
			m.admin_document_tier_summary({ tier: tierLabel(data.document.tier, 'list') }),
			m.admin_scope_group_count({ count: data.groupIds.length })
		].join(' · ')
	);

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.title];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const filesFor = (locale: string) => data.document.files.filter((file) => file.locale === locale);

	const fileMeta = (file: (typeof data.document.files)[number]) =>
		[
			`v${file.version}`,
			formatBytes(file.sizeBytes, data.locale),
			...(file.pageCount === null ? [] : [m.admin_file_pages({ count: file.pageCount })])
		].join(' · ');

	let takedownConfirmed = $state(false);
</script>

{#snippet filePanel(locale: string)}
	<Panel title={`${m.admin_file()} (${locale})`}>
		<ul class="mb-4 divide-y text-sm">
			{#each filesFor(locale) as file (file.id)}
				<li class="flex flex-wrap items-center gap-3 py-2">
					<span class="font-mono">{file.filename}</span>
					<span class="text-ink-muted">{fileMeta(file)}</span>
					{#if file.validUntil}
						<span class="text-ink-muted">{formatDate(file.validUntil, data.locale)}</span>
					{/if}
					{#if file.isCurrent}<Badge tone="ok">{m.documents_status_current()}</Badge>{/if}

					<form method="POST" action="?/deleteFile" use:enhance={guardSubmit} class="ml-auto">
						<input type="hidden" name="fileId" value={file.id} />
						<button class="text-danger underline" disabled={submitGuard.busy}>
							{m.admin_delete()}
						</button>
					</form>
				</li>
			{:else}
				<li class="py-2 text-ink-muted">{m.admin_no_entries()}</li>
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
				<p class="text-sm text-danger sm:col-span-4">{form.message}</p>
			{/if}

			<Button variant="secondary" data-testid="file-upload-{locale}" class="justify-self-start">
				{m.admin_upload()}
			</Button>
		</form>
	</Panel>
{/snippet}

<PageHeader title={documentTitle} description={subline}>
	{#snippet actions()}
		<Badge tone={DOCUMENT_STATUS_TONE[data.document.status]} data-testid="document-status">
			{documentStatusLabel(data.document.status)}
		</Badge>

		<form method="POST" action="?/setStatus" use:enhance={guardSubmit}>
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />
			<input type="hidden" name="status" value="published" />
			<Button variant="primary" data-testid="document-publish">
				{m.admin_publish()}
			</Button>
		</form>
	{/snippet}
</PageHeader>

<StaleNotice {form} />

<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
	<div>
		<div class="mb-8 grid gap-8">
			{#each data.locales as locale (locale)}
				{@render filePanel(locale)}
			{/each}
		</div>

		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			completeness={completenessFor}
			layout="stacked"
		>
			{#snippet children(locale)}
				<div class="mb-8">
					<Panel>
						<div class="grid gap-3">
							<Field label={m.admin_title()}>
								<Input
									data-testid="translation-title-{locale}"
									form="document-translations"
									name="title.{locale}"
									value={translationFor(locale)?.title ?? ''}
								/>
							</Field>

							<Field label={m.admin_summary()}>
								<Textarea
									data-testid="translation-summary-{locale}"
									form="document-translations"
									name="summary.{locale}"
									rows={3}
									value={translationFor(locale)?.summary ?? ''}
								/>
							</Field>

							{#if form?.field === 'title' && form?.locale === locale}
								<p class="text-sm text-danger">{m.admin_error_required()}</p>
							{/if}
						</div>
					</Panel>
				</div>
			{/snippet}
		</LocaleTabs>

		<form
			id="document-translations"
			method="POST"
			action="?/saveTranslations"
			use:enhance={guardSubmit}
			class="mb-8"
		>
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />
			<Button variant="secondary" data-testid="translation-save">
				{m.admin_save()}
			</Button>
		</form>

		<form
			method="POST"
			action="?/saveMeta"
			use:enhance={guardSubmit}
			class="mb-8 grid max-w-lg gap-3"
		>
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />
			<Panel>
				<div class="grid gap-3">
					<SlugField value={data.document.slug} {form} />

					<Field
						label={m.admin_category()}
						error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
					>
						<Select name="categoryId">
							{#each data.categories as category (category.id)}
								<option value={category.id} selected={category.id === data.document.categoryId}>
									{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
								</option>
							{/each}
						</Select>
					</Field>

					<Field label={m.admin_tier()}>
						<Select name="tier">
							{#each DOCUMENT_TIERS as tier (tier)}
								<option value={tier} selected={tier === data.document.tier}>
									{tierLabel(tier, 'list')}
								</option>
							{/each}
						</Select>
					</Field>

					<Field label={m.admin_position()}>
						<Input name="position" type="number" value={data.document.position} />
					</Field>

					<fieldset class="grid gap-1">
						<legend class="text-sm font-medium">{m.admin_document_groups()}</legend>
						{#each data.groups as group (group.id)}
							<label class="flex items-center gap-2 text-sm">
								<input
									data-testid="document-group-{group.slug}"
									type="checkbox"
									name="groupIds"
									value={group.id}
									checked={data.groupIds.includes(group.id)}
								/>
								{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
							</label>
						{/each}
						{#if data.groups.length === 0}
							<p class="text-sm text-ink-muted">{m.admin_no_entries()}</p>
						{/if}
						{#if form?.field === 'groupIds'}
							<p class="text-sm text-danger">{m.admin_error_missing_group()}</p>
						{/if}
					</fieldset>

					<Button variant="secondary" data-testid="document-save" class="justify-self-start">
						{m.admin_save()}
					</Button>
				</div>
			</Panel>
		</form>
	</div>

	<div class="grid gap-4">
		<Panel title={m.admin_document_visibility()}>
			<div data-testid="document-visibility" class="grid gap-2 text-sm">
				{#if data.document.status !== 'published'}
					<p class="text-warn">{m.admin_document_visibility_unpublished()}</p>
				{/if}
				{#if data.document.tier === 'public'}
					<p>{m.admin_document_visibility_public()}</p>
				{:else}
					<ScopeSummary
						tiers={[data.document.tier]}
						groupIds={data.groupIds}
						documentCount={0}
						groupNames={Object.fromEntries(
							data.groups.map((group) => [
								group.id,
								nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug
							])
						)}
					/>
					<p class="text-ink-muted">
						{m.admin_document_live_grants({ count: data.liveGrantCount })}
					</p>
				{/if}
			</div>
		</Panel>

		<Panel title={m.admin_document_history()}>
			<ul class="grid gap-2 text-sm" data-testid="document-history">
				{#each data.history as event (event.id)}
					<li class="grid gap-0.5">
						<span>{event.sentence}</span>
						<span class="text-ink-muted">
							{formatDateTime(event.at, data.locale)} · <AuditActionName action={event.action} />
						</span>
					</li>
				{:else}
					<li class="text-ink-muted">{m.admin_no_entries()}</li>
				{/each}
			</ul>
		</Panel>

		<Panel title={m.admin_document_takedown()}>
			<div class="grid gap-3" data-testid="document-takedown">
				{#if data.document.status === 'published'}
					<Notice tone="danger" title={m.admin_document_takedown()}>
						{data.liveGrantCount === 0
							? m.admin_document_takedown_unpublish_body_none()
							: m.admin_document_takedown_unpublish_body({ count: data.liveGrantCount })}
					</Notice>

					<form method="POST" action="?/setStatus" use:enhance={guardSubmit} class="grid gap-3">
						<input
							type="hidden"
							name="expectedUpdatedAt"
							value={data.document.updatedAt.toISOString()}
						/>
						<input type="hidden" name="status" value="archived" />
						<Button variant="danger" data-testid="document-archive" class="justify-self-start">
							{m.admin_document_unpublish()}
						</Button>
					</form>

					<p class="text-sm text-ink-muted" data-testid="document-delete-blocked">
						{m.admin_document_takedown_delete_blocked()}
					</p>
				{:else}
					<Notice tone="danger" title={m.admin_document_takedown()}>
						{m.admin_document_takedown_body()}
					</Notice>

					<form method="POST" action="?/remove" use:enhance={guardSubmit} class="grid gap-3">
						<label class="flex items-start gap-2 text-sm">
							<input
								type="checkbox"
								data-testid="document-takedown-confirm"
								bind:checked={takedownConfirmed}
							/>
							<span>{m.admin_document_takedown_confirm()}</span>
						</label>

						<Button
							variant="danger"
							data-testid="document-delete"
							disabled={!takedownConfirmed}
							class="justify-self-start"
						>
							{m.admin_delete()}
						</Button>
					</form>
				{/if}
			</div>
		</Panel>
	</div>
</div>
