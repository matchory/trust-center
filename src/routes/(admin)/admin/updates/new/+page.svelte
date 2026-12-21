<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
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
	let titleInput = $state<HTMLInputElement>();

	// With JavaScript the save bar appears once something changed, so the
	// person lands where the first keystroke does that.
	onMount(() => titleInput?.focus());

	const fieldLabels = $derived({
		kind: m.admin_kind(),
		[`title.${data.defaultLocale}`]: `${m.admin_title()} (${endonym(data.defaultLocale)})`,
		[`body.${data.defaultLocale}`]: `${m.admin_body()} (${endonym(data.defaultLocale)})`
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
		<form id={formId} method="POST" use:enhance={guardSubmit} class="grid gap-6">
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
							data-testid="update-title"
							name="title.{data.defaultLocale}"
							required
							maxlength={TRANSLATION_MAX}
							aria-describedby={describedBy}
							placeholder={m.admin_placeholder_update_title()}
							class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
						/>
					{/snippet}
				</FieldControl>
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
		</form>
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
