<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'agreement-form';
	let dirty = $state(false);

	const fieldLabels = $derived(
		translatedLabels([data.defaultLocale], {
			name: m.admin_agreement_name(),
			description: m.admin_agreement_description()
		})
	);

	const nameError = $derived(
		textError(form, 'name', { max: TRANSLATION_MAX, required: true }) ??
			slugError(form, m.admin_error_slug_from_name())
	);
</script>

<EditorShell
	title={m.admin_new_agreement_title()}
	state="draft"
	meta={null}
	portalHref={null}
	{formId}
	{fieldLabels}
	saveLabel={m.admin_create()}
	bind:dirty
>
	{#snippet main()}
		<Field
			label={m.admin_agreement_name()}
			hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
			error={nameError}
		>
			<Input
				heading
				{@attach (node) => node.focus()}
				data-testid="agreement-name"
				name="name.{data.defaultLocale}"
				required
				maxlength={TRANSLATION_MAX}
				invalid={nameError !== null}
				placeholder={m.admin_placeholder_agreement_name()}
			/>
		</Field>

		<Field
			label={m.admin_agreement_description()}
			hint={m.admin_agreement_description_hint()}
			error={textError(form, 'description', { max: TRANSLATION_MAX, required: false })}
		>
			<Textarea
				data-testid="agreement-description"
				name="description.{data.defaultLocale}"
				rows={3}
				maxlength={TRANSLATION_MAX}
			/>
		</Field>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_agreement_versions()}>
			<p class="text-sm">{m.admin_agreement_create_note()}</p>
		</Panel>
	{/snippet}
</EditorShell>
