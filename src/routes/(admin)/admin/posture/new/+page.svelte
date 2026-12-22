<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'posture-form';
	let dirty = $state(false);

	const fieldLabels = $derived(
		translatedLabels([data.defaultLocale], {
			label: m.admin_posture_label(),
			statement: m.admin_posture_statement()
		})
	);

	const labelError = $derived(
		textError(form, 'label', { max: TRANSLATION_MAX, required: true }) ??
			slugError(form, m.admin_error_slug_from_name())
	);
</script>

<EditorShell
	title={m.admin_new_posture_title()}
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
			label={m.admin_posture_label()}
			hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
			error={labelError}
		>
			<Input
				heading
				{@attach (node) => node.focus()}
				data-testid="posture-label"
				name="label.{data.defaultLocale}"
				required
				maxlength={TRANSLATION_MAX}
				invalid={!!labelError}
				placeholder={m.admin_placeholder_posture_label()}
			/>
		</Field>

		<Field
			label={m.admin_posture_statement()}
			hint={m.admin_posture_statement_hint()}
			error={textError(form, 'statement', { max: TRANSLATION_MAX, required: true })}
		>
			<Textarea
				data-testid="posture-statement"
				name="statement.{data.defaultLocale}"
				rows={3}
				required
				maxlength={TRANSLATION_MAX}
			/>
		</Field>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<p class="text-sm">{m.admin_posture_create_note()}</p>
		</Panel>
	{/snippet}
</EditorShell>
