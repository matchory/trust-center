<script lang="ts">
	import { onMount } from 'svelte';
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import StatusSegmented from '#lib/components/admin/editor/StatusSegmented.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'control-form';
	let dirty = $state(false);
	let titleInput = $state<HTMLInputElement>();

	// With JavaScript the save bar appears once something changed, so the
	// person lands where the first keystroke does that.
	onMount(() => titleInput?.focus());

	const fieldLabels = $derived({
		groupId: m.admin_control_group(),
		status: m.admin_controls_column_state(),
		[`title.${data.defaultLocale}`]: `${m.admin_title()} (${endonym(data.defaultLocale)})`,
		[`description.${data.defaultLocale}`]: `${m.admin_description()} (${endonym(data.defaultLocale)})`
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
		<form id={formId} method="POST" use:enhance={guardSubmit} class="grid gap-3">
			<Field
				label={m.admin_title()}
				hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
				error={textError(form, 'title', { max: TRANSLATION_MAX, required: true }) ??
					slugError(form, m.admin_error_slug_from_name())}
			>
				<FieldControl>
					{#snippet children(describedBy)}
						<input
							bind:this={titleInput}
							data-testid="control-title"
							name="title.{data.defaultLocale}"
							required
							maxlength={TRANSLATION_MAX}
							aria-describedby={describedBy}
							class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
						/>
					{/snippet}
				</FieldControl>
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
		</form>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<!-- The one way this field fails: the group was deleted after the page
				     loaded, and the operation names the field (`foreignKeyFields`). -->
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
