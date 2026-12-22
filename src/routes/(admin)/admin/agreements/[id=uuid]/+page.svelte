<script lang="ts">
	import { enhance } from '$app/forms';
	import { agreementState, versionStanding } from '#lib/admin/agreements.ts';
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import AgreementVersionBadge from '#lib/components/admin/AgreementVersionBadge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'agreement-form';
	let dirty = $state(false);
	const hintId = $props.id();

	const template = $derived(data.template);
	const everPublished = $derived(template.versions.some((version) => version.effectiveFrom));
	const contentState = $derived(agreementState(template.effectiveVersionNumber, everPublished));
	// A new version starts from the text in force, which is what an author
	// changes; with none in force it starts empty.
	const inForce = $derived(
		template.versions.find((version) => version.version === template.effectiveVersionNumber) ?? null
	);
	// Versions are numbered after the highest so far (`createVersion`).
	const nextVersion = $derived(
		Math.max(0, ...template.versions.map((version) => version.version)) + 1
	);

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	const sentence = $derived.by(() => {
		if (template.effectiveVersionNumber !== null) {
			return m.admin_agreement_rail_in_force({ version: template.effectiveVersionNumber });
		}
		if (template.blockedLocales.length > 0) {
			return m.admin_agreement_rail_blocked({ languages: languages(template.blockedLocales) });
		}
		return m.admin_agreement_no_effective_version();
	});

	// The name is the one field a language needs; the description is optional.
	const completenessFor = (locale: string) => ({
		missing: template.names[locale] ? 0 : 1,
		total: 1
	});

	const fieldLabels = $derived({
		slug: m.admin_agreement_identifier(),
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`name.${locale}`, `${m.admin_agreement_name()} (${endonym(locale)})`],
				[`description.${locale}`, `${m.admin_agreement_description()} (${endonym(locale)})`]
			])
		)
	});

	const slugRefused = $derived(slugError(form, m.admin_error_slug()));
</script>

<!-- Any of the editor's forms refused because the agreement changed since
     this page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={nameOf(template.names, data.locale, data.defaultLocale) ?? template.slug}
	state={contentState}
	stateLabel={contentState === 'hidden' ? m.admin_agreement_state_not_in_force() : null}
	meta={null}
	portalHref={null}
	{formId}
	{fieldLabels}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={template.updatedAt.toISOString()} />

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
			>
				{#snippet children(locale)}
					<div class="grid gap-3">
						<!-- Required only once the language has anything in it: a description
						     needs its name, so that locale is refused rather than dropped. -->
						<Field
							label={m.admin_agreement_name()}
							error={form?.locale === locale
								? textError(form, 'name', { max: TRANSLATION_MAX, required: true })
								: null}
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
		</form>
	{/snippet}

	{#snippet rail()}
		<!-- In place of the publish panel: an agreement is put in force one
		     version at a time, each published from its own page with its own
		     confirmation (spec "Agreement versions"). -->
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

				<form method="POST" action="?/createVersion" use:enhance={guardSubmit} class="grid gap-2">
					{#if inForce}
						<input type="hidden" name="copyFrom" value={inForce.id} />
					{/if}
					<!-- Not while the names are unsaved: the new draft opens on its own
					     page, and the redirect would leave the edits behind. -->
					<Button
						data-testid="agreement-new-version"
						class="justify-self-start"
						disabled={dirty}
						aria-describedby={dirty ? hintId : undefined}
						onclick={(event) => {
							const question = inForce
								? m.admin_agreement_new_version_copy_confirm({
										version: nextVersion,
										from: inForce.version
									})
								: m.admin_agreement_new_version_confirm({ version: nextVersion });
							if (!confirm(question)) {
								event.preventDefault();
							}
						}}
					>
						{m.admin_agreement_new_version()}
					</Button>
					{#if dirty}
						<p id={hintId} class="text-ink-muted">{m.admin_publish_save_first()}</p>
					{/if}
				</form>
			</div>
		</Panel>

		<!-- The identifier is no address: a requester opens an agreement by its
		     id. Shown read-only, and changed behind a disclosure, as an address is. -->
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

		<HistoryPanel
			entries={data.history}
			allHref={`${localizePath('/admin/audit', data.locale)}?subjectType=nda_template&subjectId=${template.id}`}
			locale={data.locale}
		/>

		<!-- In place of a delete: acceptances point at the versions, and the
		     schema keeps every agreement for that reason (`nda.ts`). -->
		<p class="text-sm text-ink-muted" data-testid="agreement-not-deleted">
			{m.admin_agreement_not_deleted()}
		</p>
	{/snippet}
</EditorShell>
