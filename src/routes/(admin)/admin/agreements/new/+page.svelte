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
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'agreement-form';
	let dirty = $state(false);
	let nameInput = $state<HTMLInputElement>();

	// With JavaScript the save bar appears once something changed, so the
	// person lands where the first keystroke does that.
	onMount(() => nameInput?.focus());

	const language = $derived(endonym(data.defaultLocale));
	const fieldLabels = $derived({
		[`name.${data.defaultLocale}`]: `${m.admin_agreement_name()} (${language})`,
		[`description.${data.defaultLocale}`]: `${m.admin_agreement_description()} (${language})`
	});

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
		<form id={formId} method="POST" use:enhance={guardSubmit} class="grid gap-6">
			<Field
				label={m.admin_agreement_name()}
				hint={m.admin_create_locale_hint({ language })}
				error={nameError}
			>
				<FieldControl>
					{#snippet children(describedBy)}
						<input
							bind:this={nameInput}
							data-testid="agreement-name"
							name="name.{data.defaultLocale}"
							required
							maxlength={TRANSLATION_MAX}
							aria-describedby={describedBy}
							aria-invalid={nameError ? true : undefined}
							placeholder={m.admin_placeholder_agreement_name()}
							class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
						/>
					{/snippet}
				</FieldControl>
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
		</form>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_agreement_versions()}>
			<p class="text-sm">{m.admin_agreement_create_note()}</p>
		</Panel>
	{/snippet}
</EditorShell>
