<script lang="ts">
	import { filledLocales, readableSentence } from '#lib/admin/publishing.ts';
	import { subprocessorState } from '#lib/admin/subprocessors.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '#lib/bounds.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import SubprocessorLogoField from '#lib/components/admin/SubprocessorLogoField.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import ReviewPanel from '#lib/components/admin/editor/ReviewPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { flagOf } from '#lib/countries.ts';
	import { formatDay, utcDay } from '#lib/format.ts';
	import { endonym, localizePath, readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'subprocessor-form';
	let dirty = $state(false);

	const item = $derived(data.subprocessor);

	const translationFor = (locale: string) =>
		item.translations.find((translation) => translation.locale === locale) ?? null;

	const dateValue = (date: Date | null) => utcDay(date) ?? '';

	const TEXTS = [
		{ field: 'purpose', label: m.subprocessors_purpose, testId: 'purpose' },
		{ field: 'dataCategories', label: m.subprocessors_data, testId: 'datacategories' }
	] as const;

	const savedLocales = $derived(item.translations.map((translation) => translation.locale));
	const shownIn = $derived(readableIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(subprocessorState(item, shownIn));
	const ended = $derived(!!item.endedAt && item.endedAt.getTime() <= Date.now());

	let typed = $state<Record<string, Record<string, string>>>({});
	$effect(() => {
		if (!dirty) typed = {};
	});
	const liveAfterSave = $derived(
		item.published &&
			readableIn(
				[...savedLocales, ...filledLocales(typed, ['purpose', 'dataCategories'])],
				data.locales,
				data.defaultLocale
			).length > 0
	);

	const liveSentence = (inputs: { seconds: number }) => {
		if (ended) return m.admin_subprocessor_live_former(inputs);
		if (contentState !== 'announced') return m.admin_subprocessor_live(inputs);
		return m.admin_subprocessor_live_announced({
			...inputs,
			date: formatDay(item.startedAt!, data.locale)
		});
	};
	const sentence = $derived(
		readableSentence(
			shownIn,
			data,
			item.published
				? {
						none: m.admin_subprocessor_not_shown,
						some: m.admin_subprocessor_partly_shown,
						all: liveSentence
					}
				: {
						none: m.admin_subprocessor_unpublished_no_text,
						some: m.admin_subprocessor_unpublished_partly,
						all: m.admin_subprocessor_unpublished
					}
		)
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
		ownerStaffId: m.admin_owner(),
		reviewIntervalDays: m.admin_review_interval(),
		...translatedLabels(data.locales, {
			purpose: m.subprocessors_purpose(),
			dataCategories: m.subprocessors_data()
		})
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

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	stateDate={item.startedAt ? formatDay(item.startedAt, data.locale) : ''}
	meta={item.legalEntity !== item.name ? item.legalEntity : null}
	portalHref={data.portalHref}
	{formId}
	removeTranslation
	action="?/save"
	multipart
	version={item.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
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

		<!-- Enter presses the form's first submit button: it must be the save, never the logo's
		     removal. -->
		<button type="submit" hidden tabindex="-1" aria-hidden="true"></button>

		<Field label={m.admin_name()} error={nameError}>
			<Input
				heading
				data-testid="subprocessor-name"
				name="name"
				value={item.name}
				required
				maxlength={SHORT_TEXT_MAX}
				invalid={!!nameError}
			/>
		</Field>

		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={removalOf(formId, data.breadcrumb)}
			completeness={(locale) => completeness(translationFor(locale), ['purpose', 'dataCategories'])}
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
								oninput={(event) =>
									(typed[locale] = {
										...typed[locale],
										[text.field]: event.currentTarget.value
									})}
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
				<Field label={m.admin_subprocessor_col_start()} hint={m.admin_subprocessor_started_hint()}>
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
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!item.published}
			disabled={dirty}
			expectedUpdatedAt={item.updatedAt.toISOString()}
		/>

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

		<ReviewPanel
			{item}
			owners={data.owners}
			{formId}
			testId="subprocessor"
			ownerHint={data.mailOff ? null : m.admin_owner_review_hint()}
			locale={data.locale}
			{dirty}
			{form}
		/>

		<AddressPanel url={data.address} value={item.slug} {form} published={item.published} {formId} />

		<HistoryPanel entries={data.history} subject={{ type: 'subprocessor', id: item.id }} />

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
