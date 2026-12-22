<script lang="ts">
	import { controlReadableIn } from '#lib/admin/controls.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { completeness, translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import DocumentPicker from '#lib/components/admin/editor/DocumentPicker.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import StatusSegmented from '#lib/components/admin/editor/StatusSegmented.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { isShownControlStatus as shown } from '#lib/content-types.ts';
	import { endonym, languageList, languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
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
		const language = languageName(data.defaultLocale, data.locale);
		if (data.readableIn.length === 0) return m.admin_control_no_text({ language });
		if (data.readableIn.length < data.locales.length) {
			return m.admin_control_partly_shown({
				languages: languageList(data.readableIn, data.locale),
				language
			});
		}
		return m.admin_control_live({ seconds: PORTAL_CACHE_SECONDS });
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
			expectedUpdatedAt={data.control.updatedAt.toISOString()}
		/>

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

				<StatusSegmented
					value={data.control.status}
					{formId}
					onpick={(status) => (pickedStatus = status)}
				/>
			</div>
		</Panel>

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
