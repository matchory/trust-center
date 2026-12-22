<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '#lib/bounds.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import SubprocessorLogoField from '#lib/components/admin/SubprocessorLogoField.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { flagOf } from '#lib/countries.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'subprocessor-form';
	let dirty = $state(false);
	let name = $state('');

	const language = $derived(endonym(data.defaultLocale));
	const fieldLabels = $derived({
		name: m.admin_name(),
		legalEntity: m.admin_legal_entity(),
		country: m.subprocessors_country(),
		region: m.subprocessors_region(),
		domain: m.admin_subprocessor_domain(),
		logoChange: m.admin_logo(),
		...translatedLabels([data.defaultLocale], {
			purpose: m.subprocessors_purpose(),
			dataCategories: m.subprocessors_data()
		})
	});

	const textFailure = (field: string) =>
		form?.field === field
			? form?.message === 'too-long'
				? m.admin_translation_too_long({ locale: language })
				: form?.message === 'nul'
					? m.admin_error_nul()
					: m.admin_error_required()
			: null;
</script>

<EditorShell
	title={m.admin_new_subprocessor_title()}
	state="draft"
	meta={null}
	portalHref={null}
	{formId}
	multipart
	{fieldLabels}
	saveLabel={m.admin_create()}
	bind:dirty
>
	{#snippet main()}
		<Field
			label={m.admin_name()}
			error={textError(form, 'name', { max: SHORT_TEXT_MAX, required: true }) ??
				slugError(form, m.admin_error_slug_from_name())}
		>
			<Input
				heading
				{@attach (node) => node.focus()}
				data-testid="subprocessor-name"
				name="name"
				required
				maxlength={SHORT_TEXT_MAX}
				placeholder={m.admin_placeholder_subprocessor_name()}
				oninput={(event) => (name = event.currentTarget.value)}
			/>
		</Field>

		<div class="grid gap-3">
			<p class="text-sm text-ink-muted">
				{m.admin_create_locale_hint({ language })}
			</p>
			<Field label={m.subprocessors_purpose()} error={textFailure('purpose')}>
				<Textarea
					data-testid="subprocessor-purpose"
					name="purpose.{data.defaultLocale}"
					rows={2}
					maxlength={TRANSLATION_MAX}
				/>
			</Field>
			<Field label={m.subprocessors_data()} error={textFailure('dataCategories')}>
				<Textarea
					data-testid="subprocessor-data-categories"
					name="dataCategories.{data.defaultLocale}"
					rows={2}
					maxlength={TRANSLATION_MAX}
				/>
			</Field>
		</div>

		<Panel title={m.admin_subprocessor_vendor()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_legal_entity()}
					error={textError(form, 'legalEntity', { max: SHORT_TEXT_MAX, required: true })}
				>
					<Input
						data-testid="subprocessor-legal-entity"
						name="legalEntity"
						required
						maxlength={SHORT_TEXT_MAX}
						placeholder={m.admin_placeholder_legal_entity()}
					/>
				</Field>

				<SubprocessorLogoField
					{formId}
					vendorName={name}
					domain={null}
					logo={null}
					lookupAction={localizePath('/admin/subprocessors/logo', data.locale)}
					{form}
				/>
			</div>
		</Panel>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<p class="text-sm">{m.admin_subprocessor_create_note()}</p>
		</Panel>

		<Panel title={m.admin_subprocessor_location()}>
			<div class="grid gap-4">
				<Field
					label={m.subprocessors_country()}
					hint={m.admin_subprocessor_country_hint()}
					error={form?.field === 'country' ? m.admin_subprocessor_country_required() : null}
				>
					<Select
						name="country"
						form={formId}
						required
						class="w-full"
						data-testid="subprocessor-country"
					>
						<option value="" selected disabled>{m.admin_subprocessor_country_choose()}</option>
						{#each data.countries as country (country.code)}
							<option value={country.code}>{flagOf(country.code)} {country.name}</option>
						{/each}
					</Select>
				</Field>
				<Field
					label={m.subprocessors_region()}
					hint={m.admin_subprocessor_region_hint()}
					error={textError(form, 'region', { max: SHORT_TEXT_MAX, required: true })}
				>
					<Input
						data-testid="subprocessor-region"
						name="region"
						form={formId}
						required
						maxlength={SHORT_TEXT_MAX}
						placeholder={m.admin_placeholder_region()}
					/>
				</Field>
			</div>
		</Panel>
	{/snippet}
</EditorShell>
