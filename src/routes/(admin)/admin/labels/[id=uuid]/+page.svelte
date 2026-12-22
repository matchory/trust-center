<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let dirty = $state(false);
</script>

<!-- Somebody else's save landed after this page loaded. -->
<StaleNotice {form} />

<EditorShell
	title={data.label.name}
	meta={null}
	portalHref={null}
	formId="label-form"
	fieldLabels={{ name: m.admin_name(), description: m.admin_label_description() }}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<form
			id="label-form"
			method="POST"
			action="?/save"
			use:enhance={guardSubmit}
			class="grid gap-3"
		>
			<!-- What this page loaded: a save over anything else is refused. `_`-prefixed,
			     so the save bar never counts them. -->
			<input type="hidden" name="_loadedName" value={data.label.name} />
			<input type="hidden" name="_loadedDescription" value={data.label.description ?? ''} />
			<Panel>
				<div class="grid gap-3">
					<Field
						label={m.admin_name()}
						error={form?.field === 'name' ? m.admin_label_name_required() : null}
						errorTestId="error-name"
					>
						<Input
							data-testid="label-name"
							name="name"
							required
							maxlength={200}
							value={data.label.name}
							invalid={form?.field === 'name'}
						/>
					</Field>

					<Field label={m.admin_label_description()}>
						<Input
							data-testid="label-description"
							name="description"
							maxlength={500}
							value={data.label.description ?? ''}
						/>
					</Field>
				</div>
			</Panel>
		</form>
	{/snippet}

	{#snippet rail()}
		<!-- Read only: the key is what a CRM sends, so it never changes. -->
		<Panel title={m.admin_label_key()}>
			<div class="grid gap-1 text-sm">
				<span class="font-mono wrap-anywhere" data-testid="label-key-shown">{data.label.key}</span>
				<span class="text-ink-muted">{m.admin_label_key_fixed()}</span>
			</div>
		</Panel>
	{/snippet}
</EditorShell>
