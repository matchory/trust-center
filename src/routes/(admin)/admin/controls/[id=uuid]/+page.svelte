<script lang="ts">
	import { enhance } from '$app/forms';
	import { nameOf } from '#lib/admin/names.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { controlStatusLabel } from '#lib/admin/words.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import DocumentPicker from '#lib/components/admin/editor/DocumentPicker.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { CONTROL_STATUSES, SHOWN_CONTROL_STATUSES } from '#lib/content-types.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'control-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.control.translations.find((translation) => translation.locale === locale) ?? null;

	/**
	 * `title` only. `description` is deliberately excluded: the column is
	 * nullable (`db/schema/controls.ts:69` — `text('description')`, no
	 * `.notNull()`), so a locale an operator chose to leave without a
	 * description is *complete*, not one field short. Counting it left a
	 * permanent amber "missing" on a finished translation, which on a compliance
	 * console reads as unfinished work.
	 */
	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.title];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const shown = (status: string) => (SHOWN_CONTROL_STATUSES as readonly string[]).includes(status);

	// The status picked but not yet saved, so the save button names what saving
	// it does: a published control moved to "not applicable" leaves the portal.
	// Forgotten whenever the form is clean again, after a save or a discard.
	let pickedStatus = $state<string | null>(null);
	$effect(() => {
		if (!dirty) pickedStatus = null;
	});

	const sentence = $derived(
		!data.control.published
			? m.admin_control_unpublished()
			: shown(data.control.status)
				? m.admin_control_live({ seconds: PORTAL_CACHE_SECONDS })
				: m.admin_control_not_shown()
	);
	const saveLabel = $derived(
		data.control.published && shown(pickedStatus ?? data.control.status)
			? m.admin_save_and_publish_live()
			: m.admin_save()
	);

	const groupName = (id: string) => {
		const group = data.groups.find((candidate) => candidate.id === id);
		return group ? (nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug) : null;
	};

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		groupId: m.admin_control_group(),
		status: m.admin_controls_column_state(),
		evidence: m.admin_evidence(),
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`title.${locale}`, `${m.admin_title()} (${endonym(locale)})`],
				[`description.${locale}`, `${m.admin_description()} (${endonym(locale)})`]
			])
		)
	});

	const evidenceOptions = $derived(
		data.documents.map((doc) => ({
			id: doc.id,
			title: nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug,
			tier: tierLabel(doc.tier, 'list')
		}))
	);
</script>

<!-- Any of the editor's forms refused because the record changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={data.control.published ? 'published' : 'draft'}
	meta={groupName(data.control.groupId)}
	portalHref={data.portalHref}
	{formId}
	{fieldLabels}
	{saveLabel}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={data.control.updatedAt.toISOString()} />

			<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
				{#snippet children(locale)}
					<div class="grid gap-3">
						<input
							data-testid="translation-title-{locale}"
							name="title.{locale}"
							value={translationFor(locale)?.title ?? ''}
							aria-label="{m.admin_title()} ({endonym(locale)})"
							placeholder={m.admin_title()}
							class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
						/>

						<Field label={m.admin_description()}>
							<Textarea
								data-testid="translation-description-{locale}"
								name="description.{locale}"
								rows={4}
								value={translationFor(locale)?.description ?? ''}
							/>
						</Field>

						{#if form?.field === 'title' && form?.locale === locale}
							{#if form?.message === 'too-long'}
								<p data-testid="translation-too-long-{locale}" class="text-sm text-danger">
									{m.admin_translation_too_long({ locale: endonym(locale) })}
								</p>
							{:else}
								<p class="text-sm text-danger">{m.admin_error_required()}</p>
							{/if}
						{:else if form?.field === 'description' && form?.locale === locale && form?.message === 'too-long'}
							<p data-testid="translation-too-long-{locale}" class="text-sm text-danger">
								{m.admin_translation_too_long({ locale: endonym(locale) })}
							</p>
						{/if}
					</div>
				{/snippet}
			</LocaleTabs>

			<Panel title={m.admin_evidence()}>
				<DocumentPicker
					name="evidence"
					options={evidenceOptions}
					selected={data.control.evidenceDocumentIds}
				/>
				<!-- A linked document fails one way: it was deleted after the page
				     loaded, and the operation names the field (`foreignKeyFields`). -->
				{#if form?.field === 'evidence'}
					<p class="mt-3 text-sm text-danger">{m.admin_error_missing_document()}</p>
				{/if}
			</Panel>
		</form>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!data.control.published}
			disabled={dirty}
			expectedUpdatedAt={data.control.updatedAt.toISOString()}
		/>

		<!-- Outside the form element, which cannot hold the rail's own forms; each
		     input joins it by its `form` attribute. -->
		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_control_group()}
					error={form?.field === 'groupId' ? m.admin_error_missing_group() : null}
				>
					<Select name="groupId" form={formId}>
						{#each data.groups as group (group.id)}
							<option value={group.id} selected={group.id === data.control.groupId}>
								{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
							</option>
						{/each}
					</Select>
				</Field>

				<!-- Four values: a segmented control (spec "The editor"), radios under
				     their labels so it works without JavaScript. Headed as the list's
				     column is, so the two name it alike. -->
				<fieldset class="grid gap-1.5">
					<legend class="mb-1.5 text-sm font-medium text-ink">
						{m.admin_controls_column_state()}
					</legend>
					<div class="flex flex-wrap gap-1 rounded-lg border border-line-strong p-1">
						{#each CONTROL_STATUSES as status (status)}
							<label
								data-testid="control-status-{status}"
								class="cursor-pointer rounded-md px-2.5 py-1 text-sm text-ink-muted hover:bg-panel-muted has-checked:bg-accent has-checked:text-accent-ink has-focus-visible:ring-2 has-focus-visible:ring-accent"
							>
								<input
									type="radio"
									name="status"
									value={status}
									form={formId}
									checked={status === data.control.status}
									class="sr-only"
									onchange={() => (pickedStatus = status)}
								/>
								{controlStatusLabel(status)}
							</label>
						{/each}
					</div>
				</fieldset>
			</div>
		</Panel>

		<AddressPanel
			url={data.address}
			value={data.control.slug}
			{form}
			published={data.control.published}
			{formId}
		/>

		<HistoryPanel
			entries={data.history}
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=control&subjectId=${data.control.id}`
				: null}
			locale={data.locale}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={m.admin_confirm_delete()} />
	{/snippet}
</EditorShell>
