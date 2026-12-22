<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import {
		postureSectionLabel,
		postureShownIn,
		postureState,
		postureStatusLabel
	} from '#lib/admin/posture.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import SegmentedChoice from '#lib/components/admin/editor/SegmentedChoice.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import {
		MAX_PUBLIC_POSTURE_STATEMENTS,
		PORTAL_SECTION_KEYS,
		POSTURE_LINK_KINDS,
		POSTURE_STATUSES,
		type PostureLinkKind
	} from '#lib/content-types.ts';
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'posture-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.statement.translations.find((translation) => translation.locale === locale) ?? null;

	// Both are required: `posture.set_translations` refuses a locale with one
	// of them blank, and the portal prints both.
	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.label, translation?.statement];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	// The segment labels are the target fields' own names, short enough to sit
	// side by side; the list's longer words ("Ein Dokument") read as a phrase.
	const linkKindLabel = (kind: PostureLinkKind) =>
		({
			none: m.admin_posture_link_none(),
			document: m.admin_posture_link_document_field(),
			section: m.admin_posture_link_section_field(),
			url: m.admin_posture_link_url_field()
		})[kind];

	// Only the target field for the chosen kind is shown once the page's script
	// runs; before that all three are, so a save made before hydration still
	// carries whichever the kind names. Hidden, never removed: a field taken out
	// of the form would read to the save bar as a change. The action ignores the
	// two the kind does not name, so switching kinds leaves no stale target.
	// svelte-ignore state_referenced_locally
	let linkKind = $state<PostureLinkKind>(data.statement.linkKind);
	let interactive = $state(false);
	onMount(() => (interactive = true));
	$effect(() => {
		if (!dirty) linkKind = data.statement.linkKind;
	});

	const savedText = $derived(data.statement.translations.map((translation) => translation.locale));
	const shownIn = $derived(postureShownIn(savedText, data.locales, data.defaultLocale));
	const contentState = $derived(postureState(data.statement.published, shownIn));
	const full = $derived(data.shownOthers >= MAX_PUBLIC_POSTURE_STATEMENTS);

	// The texts typed but not yet saved, so the save button names what saving
	// does: a published statement given its first readable text comes onto the
	// home page. A locale counts once both fields hold text, as
	// `set_translations` takes it. Forgotten whenever the form is clean again.
	let typed = $state<Record<string, { label?: string; statement?: string }>>({});
	$effect(() => {
		if (!dirty) typed = {};
	});
	const shownAfterSave = $derived(
		postureShownIn(
			[
				...savedText,
				...Object.entries(typed)
					.filter(([, value]) => value.label?.trim() && value.statement?.trim())
					.map(([locale]) => locale)
			],
			data.locales,
			data.defaultLocale
		)
	);
	const type = (locale: string, field: 'label' | 'statement') => (event: Event) => {
		typed[locale] = {
			...typed[locale],
			[field]: (event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value
		};
	};

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	const sentence = $derived.by(() => {
		const language = languageName(data.defaultLocale, data.locale);
		// Unpublished, it says beforehand what publishing would show: without
		// text in the default language, less than every language, or nothing.
		if (!data.statement.published) {
			if (shownIn.length === 0) return m.admin_posture_unpublished_no_text({ language });
			if (shownIn.length < data.locales.length) {
				return m.admin_posture_unpublished_partly({ languages: languages(shownIn), language });
			}
			return m.admin_posture_unpublished();
		}
		if (shownIn.length === 0) return m.admin_posture_not_shown({ language });
		if (shownIn.length < data.locales.length) {
			return m.admin_posture_partly_shown({ languages: languages(shownIn), language });
		}
		return m.admin_posture_live({ seconds: PORTAL_CACHE_SECONDS });
	});
	const saveLabel = $derived(
		data.statement.published && shownAfterSave.length > 0
			? m.admin_save_and_publish_live()
			: m.admin_save()
	);

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		status: m.admin_posture_status(),
		linkKind: m.admin_posture_link(),
		linkDocumentId: m.admin_posture_link_document_field(),
		linkSection: m.admin_posture_link_section_field(),
		linkUrl: m.admin_posture_link_url_field(),
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`label.${locale}`, `${m.admin_posture_label()} (${endonym(locale)})`],
				[`statement.${locale}`, `${m.admin_posture_statement()} (${endonym(locale)})`]
			])
		)
	});

	const deleteText = $derived(
		(contentState === 'published'
			? m.admin_posture_delete_confirm_live
			: m.admin_posture_delete_confirm)({ name: data.breadcrumb })
	);

	/** Why a translated field was refused, under its own language only. */
	const translationError = (locale: string, field: 'label' | 'statement') =>
		form?.locale === locale
			? textError(form, field, { max: TRANSLATION_MAX, required: true })
			: null;

	const refusedFull = $derived(form?.field === 'published' && form?.message === 'precondition');
</script>

<!-- Any of the editor's forms refused because the record changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={data.statement.status === 'none' ? null : postureStatusLabel(data.statement.status)}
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
				value={data.statement.updatedAt.toISOString()}
			/>

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
			>
				{#snippet children(locale)}
					<div class="grid gap-3">
						<Field label={m.admin_posture_label()} error={translationError(locale, 'label')}>
							<Input
								data-testid="translation-label-{locale}"
								name="label.{locale}"
								value={translationFor(locale)?.label ?? ''}
								maxlength={TRANSLATION_MAX}
								placeholder={m.admin_placeholder_posture_label()}
								oninput={type(locale, 'label')}
							/>
						</Field>

						<Field
							label={m.admin_posture_statement()}
							hint={m.admin_posture_statement_hint()}
							error={translationError(locale, 'statement')}
						>
							<Textarea
								data-testid="translation-statement-{locale}"
								name="statement.{locale}"
								rows={3}
								maxlength={TRANSLATION_MAX}
								value={translationFor(locale)?.statement ?? ''}
								oninput={type(locale, 'statement')}
							/>
						</Field>
					</div>
				{/snippet}
			</LocaleTabs>

			<Panel title={m.admin_posture_link()}>
				<div class="grid gap-4">
					<SegmentedChoice
						legend={m.admin_posture_link_kind()}
						name="linkKind"
						options={POSTURE_LINK_KINDS.map((kind) => ({
							value: kind,
							label: linkKindLabel(kind)
						}))}
						value={data.statement.linkKind}
						testIdPrefix="posture-link-kind"
						onpick={(kind) => (linkKind = kind as PostureLinkKind)}
					/>

					<div class={interactive && linkKind !== 'document' ? 'hidden' : 'contents'}>
						<!-- The one way this fails besides being empty: the document was
						     deleted after the page loaded (`foreignKeyFields`). -->
						<Field
							label={m.admin_posture_link_document_field()}
							error={form?.field === 'linkDocumentId' ? m.admin_posture_error_link_target() : null}
						>
							<Select name="linkDocumentId" data-testid="posture-link-document">
								<option value="">{m.admin_posture_link_document_choose()}</option>
								{#each data.documents as doc (doc.id)}
									<option value={doc.id} selected={doc.id === data.statement.linkDocumentId}>
										{nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug}
										({tierLabel(doc.tier, 'list')})
									</option>
								{/each}
							</Select>
						</Field>
					</div>
					<div class={interactive && linkKind !== 'section' ? 'hidden' : 'contents'}>
						<Field
							label={m.admin_posture_link_section_field()}
							error={form?.field === 'linkSection' ? m.admin_posture_error_link_target() : null}
						>
							<Select name="linkSection" data-testid="posture-link-section">
								<option value="">{m.admin_posture_link_section_choose()}</option>
								{#each PORTAL_SECTION_KEYS as section (section)}
									<option value={section} selected={section === data.statement.linkSection}>
										{postureSectionLabel(section)}
									</option>
								{/each}
							</Select>
						</Field>
					</div>
					<div class={interactive && linkKind !== 'url' ? 'hidden' : 'contents'}>
						<Field
							label={m.admin_posture_link_url_field()}
							hint={m.admin_posture_link_url_hint()}
							error={form?.field === 'linkUrl' ? m.admin_posture_error_link_url() : null}
						>
							<Input
								type="url"
								name="linkUrl"
								data-testid="posture-link-url"
								value={data.statement.linkUrl ?? ''}
								placeholder={m.admin_placeholder_posture_url()}
							/>
						</Field>
					</div>
				</div>
			</Panel>
		</form>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!data.statement.published}
			disabled={dirty}
			blocked={!data.statement.published && (full || refusedFull)
				? m.admin_posture_publish_full({ max: MAX_PUBLIC_POSTURE_STATEMENTS })
				: null}
			expectedUpdatedAt={data.statement.updatedAt.toISOString()}
		/>

		<!-- Outside the form element, which cannot hold the rail's own forms; the
		     radios join it by their `form` attribute. -->
		<Panel title={m.admin_rail_classification()}>
			<SegmentedChoice
				legend={m.admin_posture_status()}
				name="status"
				options={POSTURE_STATUSES.map((status) => ({
					value: status,
					label: postureStatusLabel(status)
				}))}
				value={data.statement.status}
				{formId}
				testIdPrefix="posture-status"
			/>
			<p class="mt-2 text-sm text-ink-muted">{m.admin_posture_status_hint()}</p>
		</Panel>

		<AddressPanel
			url={data.address}
			value={data.statement.slug}
			{form}
			published={data.statement.published}
			{formId}
		/>

		<HistoryPanel
			entries={data.history}
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=posture_statement&subjectId=${data.statement.id}`
				: null}
			locale={data.locale}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
