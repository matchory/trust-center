<script lang="ts">
	import { enhance } from '$app/forms';
	import { certificationShownIn, certificationState } from '#lib/admin/certifications.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '#lib/bounds.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { utcDay } from '#lib/format.ts';
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'certification-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.certification.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const fields = [translationFor(locale)?.scope];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const dateValue = (date: Date | null) => utcDay(date) ?? '';

	const savedScopes = $derived(
		data.certification.translations.map((translation) => translation.locale)
	);
	const shownIn = $derived(certificationShownIn(savedScopes, data.locales, data.defaultLocale));
	const contentState = $derived(certificationState(data.certification.published, shownIn));

	// The scopes typed but not yet saved, so the save button names what saving
	// does: a published certification given its first scope comes onto the
	// portal. A blank one changes nothing, as `set_translations` skips it.
	// Forgotten whenever the form is clean again, after a save or a discard.
	let typedScopes = $state<Record<string, string>>({});
	$effect(() => {
		if (!dirty) typedScopes = {};
	});
	const shownAfterSave = $derived(
		certificationShownIn(
			[
				...savedScopes,
				...Object.entries(typedScopes)
					.filter(([, value]) => value.trim())
					.map(([locale]) => locale)
			],
			data.locales,
			data.defaultLocale
		)
	);

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	const sentence = $derived.by(() => {
		const language = languageName(data.defaultLocale, data.locale);
		// Unpublished, it says beforehand what publishing would show: without a
		// scope in the default language, less than every language, or nothing.
		if (!data.certification.published) {
			if (shownIn.length === 0) return m.admin_certification_unpublished_no_scope({ language });
			if (shownIn.length < data.locales.length) {
				return m.admin_certification_unpublished_partly({
					languages: languages(shownIn),
					language
				});
			}
			return m.admin_certification_unpublished();
		}
		if (shownIn.length === 0) return m.admin_certification_not_shown({ language });
		if (shownIn.length < data.locales.length) {
			return m.admin_certification_partly_shown({ languages: languages(shownIn), language });
		}
		return m.admin_certification_live({ seconds: PORTAL_CACHE_SECONDS });
	});
	const saveLabel = $derived(
		data.certification.published && shownAfterSave.length > 0
			? m.admin_save_and_publish_live()
			: m.admin_save()
	);

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		framework: m.admin_framework(),
		issuer: m.admin_issuer(),
		validFrom: m.admin_valid_from(),
		validUntil: m.admin_valid_until(),
		certificateDocumentId: m.admin_certificate(),
		...Object.fromEntries(
			data.locales.map((locale) => [`scope.${locale}`, `${m.admin_scope()} (${endonym(locale)})`])
		)
	});

	const deleteText = $derived(
		(contentState === 'hidden'
			? m.admin_certification_delete_confirm
			: data.certification.published
				? m.admin_certification_delete_confirm_live
				: m.admin_certification_delete_confirm)({ name: data.certification.framework })
	);

	const frameworkError = $derived(
		textError(form, 'framework', { max: SHORT_TEXT_MAX, required: true })
	);
</script>

<!-- Any of the editor's forms refused because the record changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={data.certification.issuer}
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
			<input
				type="hidden"
				name="expectedUpdatedAt"
				value={data.certification.updatedAt.toISOString()}
			/>

			<!-- The framework is a name, the same in every language, so it sits above
			     the language tabs rather than in them. -->
			<Field label={m.admin_framework()} error={frameworkError}>
				<FieldControl>
					{#snippet children(describedBy)}
						<input
							data-testid="certification-framework"
							name="framework"
							value={data.certification.framework}
							required
							maxlength={SHORT_TEXT_MAX}
							aria-describedby={describedBy}
							aria-invalid={frameworkError ? true : undefined}
							class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
						/>
					{/snippet}
				</FieldControl>
			</Field>

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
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
								oninput={(event) =>
									(typedScopes[locale] = (event.currentTarget as HTMLTextAreaElement).value)}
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

					<!-- The one way this field fails: the document was deleted after the
					     page loaded, and the operation names the field (`foreignKeyFields`). -->
					<Field
						label={m.admin_certificate_document()}
						hint={m.admin_certificate_document_hint({
							language: languageName(data.defaultLocale, data.locale)
						})}
						error={form?.field === 'certificateDocumentId'
							? m.admin_error_missing_document()
							: null}
					>
						<Select name="certificateDocumentId" data-testid="certification-document">
							<option value="">{m.admin_certificate_document_none()}</option>
							{#each data.documents as doc (doc.id)}
								<option
									value={doc.id}
									selected={doc.id === data.certification.certificateDocumentId}
								>
									{nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug}
									({tierLabel(doc.tier, 'list')})
								</option>
							{/each}
						</Select>
					</Field>
				</div>
			</Panel>
		</form>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!data.certification.published}
			disabled={dirty}
			expectedUpdatedAt={data.certification.updatedAt.toISOString()}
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
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=certification&subjectId=${data.certification.id}`
				: null}
			locale={data.locale}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
