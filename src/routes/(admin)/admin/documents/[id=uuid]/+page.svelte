<script lang="ts">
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

	// The same fallback order the documents list uses, so a document is called
	// the same thing on both screens: the operator's locale, then the
	// deployment's default, then the slug.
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

	// A6's take-down gate. Local state rather than a `required` checkbox inside
	// the form, because the button has to *read* as unavailable before it is
	// pressed — a native validation message after the click is a refusal the
	// operator discovers too late to be a confirmation.
	let takedownConfirmed = $state(false);

	// Which pane is being dragged over — a locale rather than a boolean, because
	// every pane is on screen now and two drop targets must not both light up.
</script>

<!-- A6 **leads with the file**: the current file, what it is, and a dashed
     target to replace it — then the translations, then everything else. The
     build led with the metadata form and left this at the bottom of each locale
     pane, which is the reverse of the order the screen is used in.
     One panel per locale, where A6 draws one: a document's files are per-locale
     in this data model, and the figure does not know that. -->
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
						<!-- Not a `Button`, so it reads the guard itself: deleting a file
						     moves the document's version like every other form here. -->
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

			<!-- §9.5's replace dropzone, shared with A7's logo control. -->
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

<!-- A6 titles this page with the document's **translated title** and puts the
     slug in a sub-line beside what the document is — `soc2-type-ii · nda tier ·
     2 groups`. The slug is the operator's URL handle, not the document's name,
     and it was the whole heading until phase 6.
     A6's fourth element, a download count, has no source: downloads are only in
     the audit log with the document id inside `meta`, so counting them is a
     jsonb scan rather than a column. Left out rather than approximated. -->
<PageHeader title={documentTitle} description={subline}>
	{#snippet actions()}
		<Badge tone={DOCUMENT_STATUS_TONE[data.document.status]} data-testid="document-status">
			{documentStatusLabel(data.document.status)}
		</Badge>

		<!-- Publish only. Taking a document *down* moved into the take-down block
		     with its warning and its grant count (`DOC-TAKEDOWN-IS-DELETE`), so
		     one operation has one control — a header Archive beside a block that
		     also unpublishes is the same write under two words. This button stays
		     because it is also the undo: re-publishing is how an unpublished
		     document comes back. -->
		<form method="POST" action="?/setStatus" use:enhance={guardSubmit}>
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />
			<input type="hidden" name="status" value="published" />
			<Button variant="primary" data-testid="document-publish">
				{m.admin_publish()}
			</Button>
		</form>
	{/snippet}
</PageHeader>

<!-- Any form refused because the document changed since this page loaded:
     a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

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
			{/snippet}
		</LocaleTabs>

		<form
			id="document-translations"
			method="POST"
			action="?/saveTranslations"
			use:enhance={guardSubmit}
			class="mb-8"
		>
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />
			<Button variant="secondary" data-testid="translation-save">
				{m.admin_save()}
			</Button>
		</form>

		<!-- Last, because A6 does not draw it at all: its tier, groups and portal
		     order live in the "Who can see it" rail, which is a rail this phase
		     files rather than rebuilds (`REDESIGN-STRUCTURAL-GAPS`). Until then the
		     fields have to be somewhere, and somewhere is after the two things the
		     screen is actually opened for. -->
		<form
			method="POST"
			action="?/saveMeta"
			use:enhance={guardSubmit}
			class="mb-8 grid max-w-lg gap-3"
		>
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={data.document.updatedAt.toISOString()} />
			<Panel>
				<div class="grid gap-3">
					<Field
						label={m.admin_slug()}
						hint={m.admin_slug_hint()}
						error={form?.field === 'slug'
							? form.message === 'duplicate'
								? m.admin_error_slug_taken()
								: m.admin_error_slug()
							: null}
					>
						<Input name="slug" value={data.document.slug} />
					</Field>

					<!-- A category or a group fails one way: it was deleted after the
					     page loaded, and the operation names the field
					     (`foreignKeyFields`). -->
					<Field
						label={m.admin_category()}
						error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
					>
						<Select name="categoryId">
							{#each data.categories as category (category.id)}
								<option value={category.id} selected={category.id === data.document.categoryId}>
									{category.names[data.locale] ??
										category.names[data.defaultLocale] ??
										category.slug}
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
								{group.names[data.locale] ?? group.names[data.defaultLocale] ?? group.slug}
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
					<!-- Reachability needs both tier and status: the delivery route and
					     the portal listing both gate on `status = 'published'`, so an
					     unpublished document's scope below is not wrong, only not yet in
					     effect — and a freshly created document is `draft`, so this is the
					     ordinary case, not an edge one. One line above both branches,
					     rather than a check inside each, so the class of "reachable
					     according to the rail, unreachable in fact" is closed in one place. -->
					<p class="text-warn">{m.admin_document_visibility_unpublished()}</p>
				{/if}
				{#if data.document.tier === 'public'}
					<!-- No grant gates a `public` document, so `ScopeSummary` (built for
					     the `request`/`nda` tiers a grant actually restricts) would render
					     its empty-scope fallback here — which reads as an assurance of
					     restriction that isn't true. Stated directly instead, and the
					     live-grant count is left out: "0 live grants" beside a sentence
					     that already says no grant is involved is noise, not information. -->
					<p>{m.admin_document_visibility_public()}</p>
				{:else}
					<!-- Who can see it, from the scope the document already carries. The
					     same component the queue and the grants list use, so three
					     screens cannot come to describe one scope three ways. -->
					<ScopeSummary
						tiers={[data.document.tier]}
						groupIds={data.groupIds}
						documentCount={0}
						groupNames={Object.fromEntries(
							data.groups.map((group) => [
								group.id,
								group.names[data.locale] ?? group.names[data.defaultLocale] ?? group.slug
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

		<!-- §9.5's danger block, and A10's rule that destructive is outlined
		     until pressed.

		     **Two operations on a ladder, not one button** (`DOC-TAKEDOWN-IS-DELETE`).
		     A6 draws this block as `Unpublish document` — *"the file and its audit
		     trail are kept"* — and the build offered a delete that destroys every
		     stored file, behind the same wording. They are different operations and
		     only one is reversible, which is not a distinction a compliance product
		     may leave to a reader of a paragraph.

		     So a published document can only be taken *down*, and only a document
		     already down can be deleted. The reversible step needs no checkbox and
		     the irreversible one does — the gate is where the asymmetry becomes
		     visible, rather than something both share. -->
		<Panel title={m.admin_document_takedown()}>
			<div class="grid gap-3" data-testid="document-takedown">
				{#if data.document.status === 'published'}
					<Notice tone="danger" title={m.admin_document_takedown()}>
						{data.liveGrantCount === 0
							? m.admin_document_takedown_unpublish_body_none()
							: m.admin_document_takedown_unpublish_body({ count: data.liveGrantCount })}
					</Notice>

					<!-- `?/setStatus`, the action the header's Archive button used to
					     post to — the reversible half existed all along and was simply
					     not what this block offered. `document-archive` moves here with
					     it: spec §10 freezes test ids against renaming, not against an
					     element moving to where its operation belongs. -->
					<form method="POST" action="?/setStatus" use:enhance={guardSubmit} class="grid gap-3">
						<!-- The version this page loaded: saving over a newer one is refused
						     rather than silently overwriting it (operations spec §Operations). -->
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

						<!-- Replaces the `window.confirm()` this button used to guard
						     itself with. A checkbox naming the cost is a confirmation; a
						     dialog saying "are you sure" is a keystroke. It also unblocks
						     the suite: a JS dialog freezes Playwright's event loop until a
						     handler dismisses it, which is why `admin-requesters.spec.ts`
						     carries one for its own screen. -->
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
