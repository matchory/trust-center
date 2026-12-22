<script lang="ts">
	import { onMount } from 'svelte';
	import { textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { postureSectionLabel, postureStatusLabel } from '#lib/admin/posture.ts';
	import { filledLocales, publishedState, readableSentence } from '#lib/admin/publishing.ts';
	import { completeness, translatedLabels } from '#lib/admin/translated.ts';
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
	import { readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'posture-form';
	let dirty = $state(false);

	const translationFor = (locale: string) =>
		data.statement.translations.find((translation) => translation.locale === locale) ?? null;

	const linkKindLabel = (kind: PostureLinkKind) =>
		({
			none: m.admin_posture_link_none(),
			document: m.admin_posture_link_document_field(),
			section: m.admin_posture_link_section_field(),
			url: m.admin_posture_link_url_field()
		})[kind];

	// Hidden, never removed: a field taken out of the form reads to the save bar as a change. All
	// three show before hydration.
	// svelte-ignore state_referenced_locally
	let linkKind = $state<PostureLinkKind>(data.statement.linkKind);
	let interactive = $state(false);
	onMount(() => (interactive = true));
	$effect(() => {
		if (!dirty) linkKind = data.statement.linkKind;
	});

	const savedLocales = $derived(
		data.statement.translations.map((translation) => translation.locale)
	);
	const shownIn = $derived(readableIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(publishedState(data.statement.published, shownIn));
	const full = $derived(data.shownOthers >= MAX_PUBLIC_POSTURE_STATEMENTS);

	let typed = $state<Record<string, Record<string, string>>>({});
	$effect(() => {
		if (!dirty) typed = {};
	});
	const liveAfterSave = $derived(
		data.statement.published &&
			readableIn(
				[...savedLocales, ...filledLocales(typed, ['label', 'statement'])],
				data.locales,
				data.defaultLocale
			).length > 0
	);
	const type = (locale: string, field: 'label' | 'statement', value: string) => {
		typed[locale] = { ...typed[locale], [field]: value };
	};

	const sentence = $derived(
		readableSentence(
			shownIn,
			data,
			data.statement.published
				? {
						none: m.admin_posture_not_shown,
						some: m.admin_posture_partly_shown,
						all: m.admin_posture_live
					}
				: {
						none: m.admin_posture_unpublished_no_text,
						some: m.admin_posture_unpublished_partly,
						all: m.admin_posture_unpublished
					}
		)
	);

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		status: m.admin_posture_status(),
		linkKind: m.admin_posture_link(),
		linkDocumentId: m.admin_posture_link_document_field(),
		linkSection: m.admin_posture_link_section_field(),
		linkUrl: m.admin_posture_link_url_field(),
		...translatedLabels(data.locales, {
			label: m.admin_posture_label(),
			statement: m.admin_posture_statement()
		})
	});

	const deleteText = $derived(
		(contentState === 'published'
			? m.admin_posture_delete_confirm_live
			: m.admin_posture_delete_confirm)({ name: data.breadcrumb })
	);

	const translationError = (locale: string, field: 'label' | 'statement') =>
		form?.locale === locale
			? textError(form, field, { max: TRANSLATION_MAX, required: true })
			: null;

	const refusedFull = $derived(form?.field === 'published' && form?.message === 'precondition');
</script>

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={data.statement.status === 'none' ? null : postureStatusLabel(data.statement.status)}
	portalHref={data.portalHref}
	{formId}
	action="?/save"
	version={data.statement.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			completeness={(locale) => completeness(translationFor(locale), ['label', 'statement'])}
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
							oninput={(event) => type(locale, 'label', event.currentTarget.value)}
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
							oninput={(event) => type(locale, 'statement', event.currentTarget.value)}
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
			subject={{ type: 'posture_statement', id: data.statement.id }}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
