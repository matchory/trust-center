<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'update-form';
	let dirty = $state(false);

	const fieldLabels = $derived({
		kind: m.admin_kind(),
		...translatedLabels([data.defaultLocale], { title: m.admin_title(), body: m.admin_body() })
	});
</script>

<EditorShell
	title={m.admin_new_update_title()}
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
			label={m.admin_title()}
			hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
			error={textError(form, 'title', { max: TRANSLATION_MAX, required: true }) ??
				slugError(form, m.admin_error_slug_from_name())}
		>
			<Input
				heading
				{@attach (node) => node.focus()}
				data-testid="update-title"
				name="title.{data.defaultLocale}"
				required
				maxlength={TRANSLATION_MAX}
				placeholder={m.admin_placeholder_update_title()}
			/>
		</Field>

		<Field
			label={m.admin_body()}
			hint={m.admin_update_body_hint()}
			error={textError(form, 'body', { max: TRANSLATION_MAX, required: true })}
		>
			<Textarea
				data-testid="update-body"
				name="body.{data.defaultLocale}"
				rows={8}
				maxlength={TRANSLATION_MAX}
				required
			/>
		</Field>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<p class="text-sm">{m.admin_update_create_note()}</p>
		</Panel>

		<Panel title={m.admin_rail_classification()}>
			<Field label={m.admin_kind()}>
				<Select data-testid="update-kind" name="kind" form={formId} class="w-full">
					{#each UPDATE_KINDS as kind (kind)}
						<option value={kind} selected={kind === 'advisory'}>{updateKindLabel(kind)}</option>
					{/each}
				</Select>
			</Field>
		</Panel>
	{/snippet}
</EditorShell>
