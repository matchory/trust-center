<script lang="ts">
	import { textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { filledLocales, publishedState, readableSentence } from '#lib/admin/publishing.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import ReviewPanel from '#lib/components/admin/editor/ReviewPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { utcDay } from '#lib/format.ts';
	import { endonym, languageName, readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'certification-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.certification.translations.find((translation) => translation.locale === locale) ?? null;

	const dateValue = (date: Date | null) => utcDay(date) ?? '';

	const savedLocales = $derived(
		data.certification.translations.map((translation) => translation.locale)
	);
	const shownIn = $derived(readableIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(publishedState(data.certification.published, shownIn));

	let typed = $state<Record<string, { scope: string }>>({});
	$effect(() => {
		if (!dirty) typed = {};
	});
	const liveAfterSave = $derived(
		data.certification.published &&
			readableIn(
				[...savedLocales, ...filledLocales(typed, ['scope'])],
				data.locales,
				data.defaultLocale
			).length > 0
	);

	const sentence = $derived(
		readableSentence(
			shownIn,
			data,
			data.certification.published
				? {
						none: m.admin_certification_not_shown,
						some: m.admin_certification_partly_shown,
						all: m.admin_certification_live
					}
				: {
						none: m.admin_certification_unpublished_no_scope,
						some: m.admin_certification_unpublished_partly,
						all: m.admin_certification_unpublished
					}
		)
	);

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		framework: m.admin_framework(),
		issuer: m.admin_issuer(),
		validFrom: m.admin_valid_from(),
		validUntil: m.admin_valid_until(),
		certificateDocumentId: m.admin_certificate(),
		ownerStaffId: m.admin_owner(),
		reviewIntervalDays: m.admin_review_interval(),
		...translatedLabels(data.locales, { scope: m.admin_scope() })
	});

	const deleteText = $derived(
		(contentState === 'published'
			? m.admin_certification_delete_confirm_live
			: m.admin_certification_delete_confirm)({ name: data.certification.framework })
	);

	const frameworkError = $derived(
		textError(form, 'framework', { max: SHORT_TEXT_MAX, required: true })
	);
</script>

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={data.certification.issuer}
	portalHref={data.portalHref}
	{formId}
	removeTranslation
	action="?/save"
	version={data.certification.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<Field label={m.admin_framework()} error={frameworkError}>
			<Input
				heading
				data-testid="certification-framework"
				name="framework"
				value={data.certification.framework}
				required
				maxlength={SHORT_TEXT_MAX}
				invalid={!!frameworkError}
			/>
		</Field>

		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={removalOf(formId, data.breadcrumb)}
			completeness={(locale) => completeness(translationFor(locale), ['scope'])}
		>
			{#snippet children(locale)}
				<div class="grid gap-3">
					<Field label={m.admin_scope()}>
						<Textarea
							data-testid="translation-scope-{locale}"
							name="scope.{locale}"
							rows={3}
							maxlength={TRANSLATION_MAX}
							value={translationFor(locale)?.scope ?? ''}
							oninput={(event) => (typed[locale] = { scope: event.currentTarget.value })}
						/>
					</Field>
					{#if form?.field === 'scope' && form?.locale === locale}
						{#if form?.message === 'too-long'}
							<p data-testid="translation-too-long-{locale}" class="text-sm text-danger">
								{m.admin_translation_too_long({ locale: endonym(locale) })}
							</p>
						{:else}
							<p class="text-sm text-danger">
								{textError(form, 'scope', { max: TRANSLATION_MAX, required: true })}
							</p>
						{/if}
					{/if}
				</div>
			{/snippet}
		</LocaleTabs>

		<Panel title={m.admin_certificate()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_issuer()}
					error={textError(form, 'issuer', { max: SHORT_TEXT_MAX, required: false })}
				>
					<Input
						data-testid="certification-issuer"
						name="issuer"
						maxlength={SHORT_TEXT_MAX}
						value={data.certification.issuer ?? ''}
					/>
				</Field>

				<div class="grid gap-4 sm:grid-cols-2">
					<Field label={m.admin_valid_from()}>
						<Input
							data-testid="certification-valid-from"
							type="date"
							name="validFrom"
							value={dateValue(data.certification.validFrom)}
						/>
					</Field>
					<Field label={m.admin_valid_until()}>
						<Input
							data-testid="certification-valid-until"
							type="date"
							name="validUntil"
							value={dateValue(data.certification.validUntil)}
						/>
					</Field>
				</div>

				<Field
					label={m.admin_certificate_document()}
					hint={m.admin_certificate_document_hint({
						language: languageName(data.defaultLocale, data.locale)
					})}
					error={form?.field === 'certificateDocumentId' ? m.admin_error_missing_document() : null}
				>
					<Select name="certificateDocumentId" data-testid="certification-document">
						<option value="">{m.admin_certificate_document_none()}</option>
						{#each data.documents as doc (doc.id)}
							<option value={doc.id} selected={doc.id === data.certification.certificateDocumentId}>
								{nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug}
								({tierLabel(doc.tier, 'list')})
							</option>
						{/each}
					</Select>
				</Field>
			</div>
		</Panel>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!data.certification.published}
			disabled={dirty}
			expectedUpdatedAt={data.certification.updatedAt.toISOString()}
		/>

		<ReviewPanel
			item={data.certification}
			owners={data.owners}
			{formId}
			testId="certification"
			ownerHint={data.mailOff ? null : m.admin_owner_expiry_hint()}
			locale={data.locale}
			{dirty}
			{form}
		/>

		<AddressPanel
			url={data.address}
			value={data.certification.slug}
			{form}
			published={data.certification.published}
			{formId}
		/>

		<HistoryPanel
			entries={data.history}
			subject={{ type: 'certification', id: data.certification.id }}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
