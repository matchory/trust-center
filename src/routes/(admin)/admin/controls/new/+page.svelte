<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import StatusSegmented from '#lib/components/admin/editor/StatusSegmented.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'control-form';
	let dirty = $state(false);

	const fieldLabels = $derived({
		groupId: m.admin_control_group(),
		status: m.admin_controls_column_state(),
		...translatedLabels([data.defaultLocale], {
			title: m.admin_title(),
			description: m.admin_description()
		})
	});
</script>

<EditorShell
	title={m.admin_new_control_title()}
	state="draft"
	meta={null}
	portalHref={null}
	{formId}
	{fieldLabels}
	saveLabel={m.admin_create()}
	bind:dirty
>
	{#snippet main()}
		<div class="grid gap-3">
			<Field
				label={m.admin_title()}
				hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
				error={textError(form, 'title', { max: TRANSLATION_MAX, required: true }) ??
					slugError(form, m.admin_error_slug_from_name())}
			>
				<Input
					heading
					{@attach (node) => node.focus()}
					data-testid="control-title"
					name="title.{data.defaultLocale}"
					required
					maxlength={TRANSLATION_MAX}
				/>
			</Field>

			<Field
				label={m.admin_description()}
				error={textError(form, 'description', { max: TRANSLATION_MAX, required: false })}
			>
				<Textarea
					data-testid="control-description"
					name="description.{data.defaultLocale}"
					rows={4}
					maxlength={TRANSLATION_MAX}
				/>
			</Field>
		</div>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_control_group()}
					error={form?.field === 'groupId' ? m.admin_error_missing_group() : null}
				>
					<Select data-testid="control-group" name="groupId" form={formId} required>
						{#each data.groups as group (group.id)}
							<option value={group.id}>
								{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
							</option>
						{/each}
					</Select>
				</Field>

				<StatusSegmented value="planned" {formId} />
			</div>
		</Panel>
	{/snippet}
</EditorShell>
