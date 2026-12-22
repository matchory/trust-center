<script lang="ts">
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { LABEL_DESCRIPTION_MAX } from '#lib/admin/labels.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let dirty = $state(false);
</script>

<StaleNotice {form} />

<EditorShell
	title={data.label.name}
	meta={null}
	portalHref={null}
	formId="label-form"
	action="?/save"
	fieldLabels={{ name: m.admin_name(), description: m.admin_label_description() }}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<!-- `_`-prefixed, so the save bar never counts them. -->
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

				<Field
					label={m.admin_label_description()}
					error={form?.field === 'description'
						? m.admin_error_too_long({ max: LABEL_DESCRIPTION_MAX })
						: null}
					errorTestId="error-description"
				>
					<Input
						data-testid="label-description"
						name="description"
						maxlength={LABEL_DESCRIPTION_MAX}
						invalid={form?.field === 'description'}
						value={data.label.description ?? ''}
					/>
				</Field>
			</div>
		</Panel>
	{/snippet}

	{#snippet rail()}
		<Panel title={m.admin_label_key()}>
			<div class="grid gap-1 text-sm">
				<span class="font-mono wrap-anywhere" data-testid="label-key-shown">{data.label.key}</span>
				<span class="text-ink-muted">{m.admin_label_key_fixed()}</span>
			</div>
		</Panel>
	{/snippet}
</EditorShell>
