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

	const formId = 'posture-form';
	let dirty = $state(false);
	let labelInput = $state<HTMLInputElement>();

	// With JavaScript the save bar appears once something changed, so the
	// person lands where the first keystroke does that.
	onMount(() => labelInput?.focus());

	const fieldLabels = $derived({
		[`label.${data.defaultLocale}`]: `${m.admin_posture_label()} (${endonym(data.defaultLocale)})`,
		[`statement.${data.defaultLocale}`]: `${m.admin_posture_statement()} (${endonym(data.defaultLocale)})`
	});

	// Both are required together: a label with no statement is refused on the
	// statement, and with neither there is nothing to make the address from.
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
		<form id={formId} method="POST" use:enhance={guardSubmit} class="grid gap-6">
			<Field
				label={m.admin_posture_label()}
				hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
				error={labelError}
			>
				<FieldControl>
					{#snippet children(describedBy)}
						<input
							bind:this={labelInput}
							data-testid="posture-label"
							name="label.{data.defaultLocale}"
							required
							maxlength={TRANSLATION_MAX}
							aria-describedby={describedBy}
							aria-invalid={labelError ? true : undefined}
							placeholder={m.admin_placeholder_posture_label()}
							class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
						/>
					{/snippet}
				</FieldControl>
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
		</form>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<p class="text-sm">{m.admin_posture_create_note()}</p>
		</Panel>
	{/snippet}
</EditorShell>
