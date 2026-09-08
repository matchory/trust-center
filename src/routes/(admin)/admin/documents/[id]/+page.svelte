<script lang="ts">
	import { enhance } from '$app/forms';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import Textarea from '$lib/components/ui/Textarea.svelte';
	import LocaleTabs from '$lib/components/admin/LocaleTabs.svelte';
	import { DOCUMENT_TIERS } from '$lib/content-types';
	import { formatBytes, formatDate } from '$lib/format';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.document.translations.find((translation) => translation.locale === locale) ?? null;

	/**
	 * `title` only. `summary` is deliberately excluded: the column is nullable
	 * (`db/schema/documents.ts:72` — `text('summary')`, no `.notNull()`), so a
	 * locale an operator chose to leave without a summary is *complete*, not one
	 * field short. Counting it left a permanent amber "missing" on a finished
	 * translation, which on a compliance console reads as unfinished work.
	 */
	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.title];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const filesFor = (locale: string) => data.document.files.filter((file) => file.locale === locale);

	/**
	 * The page count joins the version and size rather than taking a column of
	 * its own — the list is a row of metadata, and a fourth column of mostly
	 * three-character values would cost more width than it explains. It is
	 * omitted when null, which is what every file stored before the column
	 * existed carries: "0 pages" would read as an empty PDF, not as no answer.
	 */
	const fileMeta = (file: (typeof data.document.files)[number]) =>
		[
			`v${file.version}`,
			formatBytes(file.sizeBytes, data.locale),
			...(file.pageCount === null ? [] : [m.admin_file_pages({ count: file.pageCount })])
		].join(' · ');

	const STATUS_TONE: Record<string, 'ok' | 'neutral' | 'danger' | 'warn'> = {
		draft: 'warn',
		published: 'ok',
		archived: 'neutral'
	};
</script>

<PageHeader title={data.document.slug}>
	{#snippet actions()}
		<Badge tone={STATUS_TONE[data.document.status] ?? 'neutral'} data-testid="document-status">
			{data.document.status}
		</Badge>

		<form method="POST" action="?/setStatus" use:enhance>
			<input type="hidden" name="status" value="published" />
			<Button variant="primary" data-testid="document-publish">
				{m.admin_publish()}
			</Button>
		</form>

		<form method="POST" action="?/setStatus" use:enhance>
			<input type="hidden" name="status" value="archived" />
			<Button data-testid="document-archive">
				{m.admin_archive()}
			</Button>
		</form>
	{/snippet}
</PageHeader>

<form method="POST" action="?/saveMeta" use:enhance class="mb-8 grid max-w-lg gap-3">
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_slug()}>
				<Input name="slug" value={data.document.slug} />
			</Field>

			<Field label={m.admin_category()}>
				<Select name="categoryId">
					{#each data.categories as category (category.id)}
						<option value={category.id} selected={category.id === data.document.categoryId}>
							{category.names[data.locale] ?? category.slug}
						</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_tier()}>
				<Select name="tier">
					{#each DOCUMENT_TIERS as tier (tier)}
						<option value={tier} selected={tier === data.document.tier}>{tier}</option>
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
						{group.names[data.locale] ?? group.slug}
					</label>
				{/each}
				{#if data.groups.length === 0}
					<p class="text-sm text-ink-muted">{m.admin_no_entries()}</p>
				{/if}
			</fieldset>

			<Button variant="primary" data-testid="document-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
	{#snippet children(locale)}
		<!-- Associated with the translation form by id rather than nested in it.
		     This pane also carries the upload and delete forms, and a <form>
		     inside a <form> is dropped by the parser — wrapping the tab strip
		     would silently disable uploading. -->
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

						<form method="POST" action="?/deleteFile" use:enhance class="ml-auto">
							<input type="hidden" name="fileId" value={file.id} />
							<button class="text-danger underline">{m.admin_delete()}</button>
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
				use:enhance
				class="grid gap-3 sm:grid-cols-4 sm:items-end"
			>
				<input type="hidden" name="locale" value={locale} />

				<label class="grid gap-1 text-sm sm:col-span-2">
					{m.admin_file()}
					<input
						data-testid="file-input-{locale}"
						type="file"
						name="file"
						accept="application/pdf"
						required
					/>
				</label>

				<Field label={m.admin_valid_from()}>
					<Input type="date" name="validFrom" />
				</Field>

				<Field label={m.admin_valid_until()}>
					<Input type="date" name="validUntil" />
				</Field>

				{#if form?.field === 'file' && form?.locale === locale}
					<p class="text-sm text-danger sm:col-span-4">{form.message}</p>
				{/if}

				<Button variant="primary" data-testid="file-upload-{locale}" class="justify-self-start">
					{m.admin_upload()}
				</Button>
			</form>
		</Panel>
	{/snippet}
</LocaleTabs>

<form id="document-translations" method="POST" action="?/saveTranslations" use:enhance class="mb-8">
	<Button variant="primary" data-testid="translation-save">
		{m.admin_save()}
	</Button>
</form>

<form method="POST" action="?/remove" use:enhance class="mt-10">
	<Button
		variant="danger"
		data-testid="document-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
