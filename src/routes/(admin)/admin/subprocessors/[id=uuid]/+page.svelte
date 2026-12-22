<script lang="ts">
	import { enhance } from '$app/forms';
	import { subprocessorShownIn, subprocessorState } from '#lib/admin/subprocessors.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import SubprocessorLogoField from '#lib/components/admin/SubprocessorLogoField.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { flagOf } from '#lib/countries.ts';
	import { formatDay, utcDay } from '#lib/format.ts';
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'subprocessor-form';
	let dirty = $state(false);

	const item = $derived(data.subprocessor);

	const translationFor = (locale: string) =>
		item.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.purpose, translation?.dataCategories];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const dateValue = (date: Date | null) => utcDay(date) ?? '';

	/** The two translated texts; the test ids keep the ones the old editor had. */
	const TEXTS = [
		{ field: 'purpose', label: m.subprocessors_purpose, testId: 'purpose' },
		{ field: 'dataCategories', label: m.subprocessors_data, testId: 'datacategories' }
	] as const;

	const savedLocales = $derived(item.translations.map((translation) => translation.locale));
	const shownIn = $derived(subprocessorShownIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(subprocessorState(item, shownIn));
	const ended = $derived(!!item.endedAt && item.endedAt.getTime() <= Date.now());

	// The texts typed but not yet saved, so the save button names what saving
	// does: a published subprocessor given its first texts comes onto the
	// portal. A locale needs both, as `set_translations` does. Forgotten
	// whenever the form is clean again, after a save or a discard.
	let typed = $state<Record<string, { purpose?: string; dataCategories?: string }>>({});
	$effect(() => {
		if (!dirty) typed = {};
	});
	const shownAfterSave = $derived(
		subprocessorShownIn(
			[
				...savedLocales,
				...Object.entries(typed)
					.filter(([, value]) => value.purpose?.trim() && value.dataCategories?.trim())
					.map(([locale]) => locale)
			],
			data.locales,
			data.defaultLocale
		)
	);
	const typing = (locale: string, field: 'purpose' | 'dataCategories') => (event: Event) => {
		const saved = translationFor(locale);
		const entry = (typed[locale] ??= {
			purpose: saved?.purpose ?? '',
			dataCategories: saved?.dataCategories ?? ''
		});
		entry[field] = (event.currentTarget as HTMLTextAreaElement).value;
	};

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	const sentence = $derived.by(() => {
		const language = languageName(data.defaultLocale, data.locale);
		// Unpublished, it says beforehand what publishing would show.
		if (!item.published) {
			if (shownIn.length === 0) return m.admin_subprocessor_unpublished_no_text({ language });
			if (shownIn.length < data.locales.length) {
				return m.admin_subprocessor_unpublished_partly({ languages: languages(shownIn), language });
			}
			return m.admin_subprocessor_unpublished();
		}
		if (shownIn.length === 0) return m.admin_subprocessor_not_shown({ language });
		if (shownIn.length < data.locales.length) {
			return m.admin_subprocessor_partly_shown({ languages: languages(shownIn), language });
		}
		const seconds = PORTAL_CACHE_SECONDS;
		if (ended) return m.admin_subprocessor_live_former({ seconds });
		if (contentState === 'announced' && item.startedAt) {
			return m.admin_subprocessor_live_announced({
				date: formatDay(item.startedAt, data.locale),
				seconds
			});
		}
		return m.admin_subprocessor_live({ seconds });
	});
	const saveLabel = $derived(
		item.published && shownAfterSave.length > 0 ? m.admin_save_and_publish_live() : m.admin_save()
	);

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		name: m.admin_name(),
		legalEntity: m.admin_legal_entity(),
		country: m.subprocessors_country(),
		region: m.subprocessors_region(),
		domain: m.admin_subprocessor_domain(),
		logoChange: m.admin_logo(),
		hostingProvider: m.admin_hosting_provider(),
		dpaUrl: m.admin_dpa_url(),
		startedAt: m.admin_subprocessor_col_start(),
		endedAt: m.admin_ended_at(),
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`purpose.${locale}`, `${m.subprocessors_purpose()} (${endonym(locale)})`],
				[`dataCategories.${locale}`, `${m.subprocessors_data()} (${endonym(locale)})`]
			])
		)
	});

	const deleteText = $derived(
		[
			(item.published && contentState !== 'hidden'
				? m.admin_subprocessor_delete_confirm_live
				: m.admin_subprocessor_delete_confirm)({ name: item.name }),
			item.logo ? m.admin_subprocessor_delete_logo() : null,
			m.admin_subprocessor_delete_final()
		]
			.filter(Boolean)
			.join(' ')
	);

	const nameError = $derived(textError(form, 'name', { max: SHORT_TEXT_MAX, required: true }));
	const metaError = (field: string, required: boolean) =>
		textError(form, field, { max: SHORT_TEXT_MAX, required });
</script>

<!-- Any of the editor's forms refused because the record changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	stateDate={item.startedAt ? formatDay(item.startedAt, data.locale) : ''}
	meta={item.legalEntity !== item.name ? item.legalEntity : null}
	portalHref={data.portalHref}
	{formId}
	{fieldLabels}
	{saveLabel}
	bind:dirty
>
	{#snippet main()}
		{#if item.coverage}
			<Notice
				tone="warn"
				data-testid="subprocessor-notice"
				title={item.coverage === 'removal-unannounced'
					? m.subprocessors_notice_removal()
					: m.subprocessors_notice_addition()}
			>
				{item.coverage === 'removal-unannounced'
					? m.admin_subprocessor_notice_removal_hint()
					: m.admin_subprocessor_notice_addition_hint()}
			</Notice>
		{/if}

		<form
			id={formId}
			method="POST"
			action="?/save"
			enctype="multipart/form-data"
			use:enhance={guardSubmit}
			class="grid gap-6"
		>
			<!-- The default button: Enter in a field submits the form by its first
			     submit button, which must be the save, never the logo's removal. -->
			<button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={item.updatedAt.toISOString()} />

			<!-- The name is the vendor's, the same in every language, so it sits
			     above the language tabs rather than in them. -->
			<Field label={m.admin_name()} error={nameError}>
				<FieldControl>
					{#snippet children(describedBy)}
						<input
							data-testid="subprocessor-name"
							name="name"
							value={item.name}
							required
							maxlength={SHORT_TEXT_MAX}
							aria-describedby={describedBy}
							aria-invalid={nameError ? true : undefined}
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
						{#each TEXTS as text (text.field)}
							<Field
								label={text.label()}
								error={form?.field === text.field && form?.locale === locale
									? form?.message === 'too-long'
										? m.admin_translation_too_long({ locale: endonym(locale) })
										: textError(form, text.field, { max: TRANSLATION_MAX, required: true })
									: null}
							>
								<Textarea
									data-testid="translation-{text.testId}-{locale}"
									name="{text.field}.{locale}"
									rows={2}
									maxlength={TRANSLATION_MAX}
									value={translationFor(locale)?.[text.field] ?? ''}
									oninput={typing(locale, text.field)}
								/>
							</Field>
						{/each}
					</div>
				{/snippet}
			</LocaleTabs>

			<Panel title={m.admin_subprocessor_vendor()}>
				<div class="grid gap-4">
					<Field label={m.admin_legal_entity()} error={metaError('legalEntity', true)}>
						<Input
							data-testid="subprocessor-legal-entity"
							name="legalEntity"
							required
							maxlength={SHORT_TEXT_MAX}
							value={item.legalEntity}
							placeholder={m.admin_placeholder_legal_entity()}
						/>
					</Field>

					<SubprocessorLogoField
						{formId}
						vendorName={item.name}
						domain={item.domain}
						logo={item.logo}
						lookupAction={localizePath('/admin/subprocessors/logo', data.locale)}
						{form}
					/>

					<Field label={m.admin_hosting_provider()} error={metaError('hostingProvider', false)}>
						<Input
							data-testid="subprocessor-hosting-provider"
							name="hostingProvider"
							maxlength={SHORT_TEXT_MAX}
							value={item.hostingProvider ?? ''}
							placeholder={m.admin_placeholder_hosting_provider()}
						/>
					</Field>

					<Field
						label={m.admin_dpa_url()}
						error={form?.field === 'dpaUrl' ? m.admin_dpa_url_error() : null}
					>
						<Input
							data-testid="subprocessor-dpa-url"
							name="dpaUrl"
							type="url"
							invalid={form?.field === 'dpaUrl'}
							value={item.dpaUrl ?? ''}
							placeholder={m.admin_placeholder_dpa_url()}
						/>
					</Field>
				</div>
			</Panel>

			<Panel title={m.admin_subprocessor_period()}>
				<div class="grid gap-4 sm:grid-cols-2">
					<Field
						label={m.admin_subprocessor_col_start()}
						hint={m.admin_subprocessor_started_hint()}
					>
						<Input
							data-testid="subprocessor-started-at"
							type="date"
							name="startedAt"
							value={dateValue(item.startedAt)}
						/>
					</Field>
					<Field label={m.admin_ended_at()} hint={m.admin_subprocessor_ended_hint()}>
						<Input
							data-testid="subprocessor-ended-at"
							type="date"
							name="endedAt"
							value={dateValue(item.endedAt)}
						/>
					</Field>
				</div>
			</Panel>
		</form>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!item.published}
			disabled={dirty}
			expectedUpdatedAt={item.updatedAt.toISOString()}
		/>

		<!-- Classification: where the data is processed. The inputs join the page
		     form by its id, as the address does. -->
		<Panel title={m.admin_subprocessor_location()}>
			<div class="grid gap-4">
				<Field label={m.subprocessors_country()} hint={m.admin_subprocessor_country_hint()}>
					<Select name="country" form={formId} class="w-full" data-testid="subprocessor-country">
						{#each data.countries as country (country.code)}
							<option value={country.code} selected={country.code === item.country}>
								{flagOf(country.code)}
								{country.name}
							</option>
						{/each}
					</Select>
				</Field>
				<Field
					label={m.subprocessors_region()}
					hint={m.admin_subprocessor_region_hint()}
					error={metaError('region', true)}
				>
					<Input
						data-testid="subprocessor-region"
						name="region"
						form={formId}
						required
						maxlength={SHORT_TEXT_MAX}
						value={item.region}
						placeholder={m.admin_placeholder_region()}
					/>
				</Field>
			</div>
		</Panel>

		<AddressPanel url={data.address} value={item.slug} {form} published={item.published} {formId} />

		<HistoryPanel
			entries={data.history}
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=subprocessor&subjectId=${item.id}`
				: null}
			locale={data.locale}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
