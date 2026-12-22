<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { SHORT_TEXT_MAX, TRANSLATION_MAX } from '#lib/bounds.ts';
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

	const formId = 'certification-form';
	let dirty = $state(false);

	const fieldLabels = $derived({
		framework: m.admin_framework(),
		issuer: m.admin_issuer(),
		...translatedLabels([data.defaultLocale], { scope: m.admin_scope() })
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
		<Field
			label={m.admin_framework()}
			error={textError(form, 'framework', { max: SHORT_TEXT_MAX, required: true }) ??
				slugError(form, m.admin_error_slug_from_name())}
		>
			<Input
				heading
				{@attach (node) => node.focus()}
				data-testid="certification-framework"
				name="framework"
				required
				maxlength={SHORT_TEXT_MAX}
				placeholder={m.admin_placeholder_framework()}
			/>
		</Field>

		<Field
			label={m.admin_scope()}
			hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
			error={textError(form, 'scope', { max: TRANSLATION_MAX, required: false })}
		>
			<Textarea
				data-testid="certification-scope"
				name="scope.{data.defaultLocale}"
				rows={3}
				maxlength={TRANSLATION_MAX}
			/>
		</Field>

		<Panel title={m.admin_certificate()}>
			<Field
				label={m.admin_issuer()}
				error={textError(form, 'issuer', { max: SHORT_TEXT_MAX, required: false })}
			>
				<Input data-testid="certification-issuer" name="issuer" maxlength={SHORT_TEXT_MAX} />
			</Field>
		</Panel>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_rail_publishing()}>
			<p class="text-sm">{m.admin_certification_create_note()}</p>
		</Panel>
	{/snippet}
</EditorShell>
