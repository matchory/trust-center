<script lang="ts">
	import { controlReadableIn } from '#lib/admin/controls.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { readableSentence } from '#lib/admin/publishing.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import DocumentPicker from '#lib/components/admin/editor/DocumentPicker.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import ReviewPanel from '#lib/components/admin/editor/ReviewPanel.svelte';
	import StatusSegmented from '#lib/components/admin/editor/StatusSegmented.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { isShownControlStatus as shown } from '#lib/content-types.ts';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'control-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.control.translations.find((translation) => translation.locale === locale) ?? null;

	let pickedStatus = $state<string | null>(null);
	let typedTitles = $state<Record<string, string>>({});
	$effect(() => {
		if (dirty) return;
		pickedStatus = null;
		typedTitles = {};
	});

	const live = $derived(
		data.control.published && shown(data.control.status) && data.readableIn.length > 0
	);
	const liveAfterSave = $derived(
		data.control.published &&
			shown(pickedStatus ?? data.control.status) &&
			controlReadableIn(
				Object.keys({ ...data.control.titles, ...typedTitles }).filter((locale) =>
					(typedTitles[locale] ?? data.control.titles[locale])?.trim()
				),
				Object.keys(data.group.names),
				data.locales,
				data.defaultLocale
			).length > 0
	);

	const sentence = $derived.by(() => {
		if (!data.control.published) return m.admin_control_unpublished();
		if (!shown(data.control.status)) return m.admin_control_not_shown();
		return readableSentence(data.readableIn, data, {
			none: m.admin_control_no_text,
			some: m.admin_control_partly_shown,
			all: m.admin_control_live
		});
	});

	const groupUnnamed = $derived(
		!data.group.names[data.defaultLocale] ? m.admin_control_group_unnamed() : null
	);
	const groupError = $derived.by(() => {
		if (form?.field !== 'groupId') return null;
		return form.message === 'precondition'
			? m.admin_control_group_unnamed()
			: m.admin_error_missing_group();
	});

	const deleteText = $derived(
		(live ? m.admin_control_delete_confirm_live : m.admin_control_delete_confirm)({
			name: data.breadcrumb
		})
	);

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		groupId: m.admin_control_group(),
		status: m.admin_controls_column_state(),
		evidence: m.admin_evidence(),
		ownerStaffId: m.admin_owner(),
		reviewIntervalDays: m.admin_review_interval(),
		...translatedLabels(data.locales, {
			title: m.admin_title(),
			description: m.admin_description()
		})
	});

	const evidenceOptions = $derived(
		data.documents.map((doc) => ({
			id: doc.id,
			title: nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug,
			tier: tierLabel(doc.tier, 'list')
		}))
	);
</script>

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={!data.control.published ? 'draft' : live ? 'published' : 'hidden'}
	meta={nameOf(data.group.names, data.locale, data.defaultLocale) ?? data.group.slug}
	portalHref={data.portalHref}
	{formId}
	removeTranslation
	action="?/save"
	version={data.control.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={removalOf(formId, data.breadcrumb)}
			completeness={(locale) => completeness(translationFor(locale), ['title'])}
		>
			{#snippet children(locale)}
				<div class="grid gap-3">
					<Input
						heading
						data-testid="translation-title-{locale}"
						name="title.{locale}"
						maxlength={TRANSLATION_MAX}
						value={translationFor(locale)?.title ?? ''}
						aria-label="{m.admin_title()} ({endonym(locale)})"
						placeholder={m.admin_title()}
						oninput={(event) => (typedTitles[locale] = event.currentTarget.value)}
					/>

					<Field label={m.admin_description()}>
						<Textarea
							data-testid="translation-description-{locale}"
							name="description.{locale}"
							rows={4}
							maxlength={TRANSLATION_MAX}
							value={translationFor(locale)?.description ?? ''}
						/>
					</Field>

					{#if (form?.field === 'title' || form?.field === 'description') && form?.locale === locale}
						{#if form?.message === 'too-long'}
							<p data-testid="translation-too-long-{locale}" class="text-sm text-danger">
								{m.admin_translation_too_long({ locale: endonym(locale) })}
							</p>
						{:else}
							<p data-testid="translation-error-{locale}" class="text-sm text-danger">
								{textError(form, form.field, {
									max: TRANSLATION_MAX,
									required: form.field === 'title'
								})}
							</p>
						{/if}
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
			{#if form?.field === 'evidence'}
				<p class="mt-3 text-sm text-danger">{m.admin_error_missing_document()}</p>
			{/if}
		</Panel>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!data.control.published}
			disabled={dirty}
			blocked={data.control.published ? null : groupUnnamed}
			expectedUpdatedAt={data.control.updatedAt.toISOString()}
		/>

		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<Field label={m.admin_control_group()} error={groupError} errorTestId="error-control-group">
					<Select name="groupId" form={formId}>
						{#each data.groups as group (group.id)}
							<option value={group.id} selected={group.id === data.control.groupId}>
								{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
							</option>
						{/each}
					</Select>
				</Field>

				<StatusSegmented
					value={data.control.status}
					{formId}
					onpick={(status) => (pickedStatus = status)}
				/>
			</div>
		</Panel>

		<ReviewPanel
			item={data.control}
			owners={data.owners}
			{formId}
			testId="control"
			ownerHint={data.mailOff ? null : m.admin_owner_review_hint()}
			locale={data.locale}
			{dirty}
			{form}
		/>

		<AddressPanel
			url={data.address}
			value={data.control.slug}
			{form}
			published={data.control.published}
			{formId}
		/>

		<HistoryPanel entries={data.history} subject={{ type: 'control', id: data.control.id }} />

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
