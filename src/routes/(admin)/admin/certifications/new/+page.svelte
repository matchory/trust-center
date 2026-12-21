<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { slugError } from '#lib/admin/form-failures.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'certification-form';
	let dirty = $state(false);
	let frameworkInput = $state<HTMLInputElement>();

	// With JavaScript the save bar appears once something changed, so the
	// person lands where the first keystroke does that.
	onMount(() => frameworkInput?.focus());

	const fieldLabels = $derived({
		framework: m.admin_framework(),
		issuer: m.admin_issuer(),
		[`scope.${data.defaultLocale}`]: `${m.admin_scope()} (${endonym(data.defaultLocale)})`
	});
</script>

<EditorShell
	title={m.admin_new_certification_title()}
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
				label={m.admin_framework()}
				error={form?.field === 'framework'
					? m.admin_error_required()
					: slugError(form, m.admin_error_slug_from_name())}
			>
				<input
					bind:this={frameworkInput}
					data-testid="certification-framework"
					name="framework"
					required
					placeholder={m.admin_placeholder_framework()}
					class="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
				/>
			</Field>

			<Field
				label={m.admin_scope()}
				hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
			>
				<Textarea data-testid="certification-scope" name="scope.{data.defaultLocale}" rows={3} />
			</Field>

			<Panel title={m.admin_certificate()}>
				<Field label={m.admin_issuer()}>
					<Input data-testid="certification-issuer" name="issuer" />
				</Field>
			</Panel>
		</form>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<p class="text-sm">{m.admin_certification_create_note()}</p>
		</Panel>
	{/snippet}
</EditorShell>
