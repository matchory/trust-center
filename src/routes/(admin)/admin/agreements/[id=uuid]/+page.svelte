<script lang="ts">
	import {
		agreementState,
		nextVersionNumber,
		versionStanding,
		versionToCopy
	} from '#lib/admin/agreements.ts';
	import { EditorForm, setEditorForm } from '#lib/admin/editor-form.svelte.ts';
	import { slugError, textError, translationError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import AgreementVersionBadge from '#lib/components/admin/AgreementVersionBadge.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { languageList, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'agreement-form';
	const editor = setEditorForm(new EditorForm());
	const hintId = $props.id();

	const template = $derived(data.template);
	const everPublished = $derived(template.versions.some((version) => version.effectiveFrom));
	const contentState = $derived(agreementState(template.effectiveVersionNumber, everPublished));
	const source = $derived(versionToCopy(template.versions, template.effectiveVersionNumber));
	const nextVersion = $derived(nextVersionNumber(template.versions));

	const sentence = $derived.by(() => {
		if (template.effectiveVersionNumber !== null) {
			return m.admin_agreement_rail_in_force({ version: template.effectiveVersionNumber });
		}
		if (template.blockedLocales.length > 0) {
			return m.admin_agreement_rail_blocked({
				languages: languageList(template.blockedLocales, data.locale)
			});
		}
		return m.admin_agreement_no_effective_version();
	});

	const fieldLabels = $derived({
		slug: m.admin_agreement_identifier(),
		...translatedLabels(data.locales, {
			name: m.admin_agreement_name(),
			description: m.admin_agreement_description()
		})
	});

	const slugRefused = $derived(slugError(form, m.admin_error_slug()));
</script>

<StaleNotice {form} />

<EditorShell
	title={nameOf(template.names, data.locale, data.defaultLocale) ?? template.slug}
	state={contentState}
	stateLabel={contentState === 'hidden' ? m.admin_agreement_state_not_in_force() : null}
	meta={null}
	portalHref={null}
	{formId}
	removeTranslation
	action="?/save"
	version={template.updatedAt}
	{fieldLabels}
	saveLabel={m.admin_save()}
>
	{#snippet main()}
		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={removalOf(
				formId,
				nameOf(template.names, data.locale, data.defaultLocale) ?? template.slug
			)}
			completeness={(locale) => completeness({ name: template.names[locale] }, ['name'])}
		>
			{#snippet children(locale)}
				<div class="grid gap-3">
					<Field
						label={m.admin_agreement_name()}
						error={translationError(form, 'name', locale)}
						errorTestId="agreement-name-error-{locale}"
					>
						<Input
							data-testid="agreement-name-{locale}"
							name="name.{locale}"
							maxlength={TRANSLATION_MAX}
							value={template.names[locale] ?? ''}
							placeholder={m.admin_placeholder_agreement_name()}
						/>
					</Field>
					<Field
						label={m.admin_agreement_description()}
						hint={m.admin_agreement_description_hint()}
						error={form?.locale === locale
							? textError(form, 'description', { max: TRANSLATION_MAX, required: false })
							: null}
					>
						<Textarea
							data-testid="agreement-description-{locale}"
							name="description.{locale}"
							rows={3}
							maxlength={TRANSLATION_MAX}
							value={template.descriptions[locale] ?? ''}
						/>
					</Field>
				</div>
			{/snippet}
		</LocaleTabs>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_agreement_versions()}>
			<div class="grid gap-3 text-sm">
				<p data-testid="agreement-state-sentence">{sentence}</p>

				{#if template.versions.length > 0}
					<ul class="grid gap-2" data-testid="agreement-versions">
						{#each template.versions as version (version.id)}
							<li class="flex flex-wrap items-center gap-2">
								<a
									href={localizePath(
										`/admin/agreements/${template.id}/versions/${version.id}`,
										data.locale
									)}
									data-testid="version-{version.version}"
									class="font-medium underline underline-offset-4"
								>
									{m.admin_agreement_version_heading({ version: version.version })}
								</a>
								<AgreementVersionBadge
									standing={versionStanding(version, template.effectiveVersionNumber)}
								/>
							</li>
						{/each}
					</ul>
				{:else}
					<p data-testid="agreement-versions-empty" class="text-ink-muted">
						{m.admin_agreement_versions_empty()}
					</p>
				{/if}

				<ConfirmAction
					action="?/createVersion"
					testId="agreement-new-version"
					tone="neutral"
					label={m.admin_agreement_new_version()}
					sentence={source
						? m.admin_agreement_new_version_copy_confirm({
								version: nextVersion,
								from: source.version
							})
						: m.admin_agreement_new_version_confirm({ version: nextVersion })}
					disabled={editor.dirty}
					describedBy={editor.dirty ? hintId : undefined}
				>
					{#snippet fields()}
						{#if source}
							<input type="hidden" name="copyFrom" value={source.id} />
						{/if}
					{/snippet}
				</ConfirmAction>
				{#if editor.dirty}
					<p id={hintId} class="text-ink-muted">{m.admin_publish_save_first()}</p>
				{/if}
			</div>
		</Panel>

		<Panel title={m.admin_agreement_identifier()}>
			<div class="grid gap-3 text-sm">
				<p class="font-mono wrap-anywhere text-ink" data-testid="agreement-identifier">
					{template.slug}
				</p>
				<details open={slugRefused !== null}>
					<summary data-testid="identifier-edit" class="cursor-pointer text-accent">
						{m.admin_agreement_identifier_change()}
					</summary>
					<div class="mt-3">
						<Field
							label={m.admin_agreement_identifier()}
							hint={m.admin_agreement_identifier_hint()}
							error={slugRefused}
							errorTestId="error-slug"
						>
							<Input name="slug" form={formId} value={template.slug} required class="font-mono" />
						</Field>
					</div>
				</details>
			</div>
		</Panel>

		<HistoryPanel entries={data.history} subject={{ type: 'nda_template', id: template.id }} />

		<p class="text-sm text-ink-muted" data-testid="agreement-not-deleted">
			{m.admin_agreement_not_deleted()}
		</p>
	{/snippet}
</EditorShell>
