<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={data.label.name} />

<!-- Somebody else's save landed after this page loaded. -->
<StaleNotice {form} />

<form method="POST" action="?/save" use:enhance={guardSubmit} class="grid max-w-lg gap-3">
	<!-- What this page loaded: a save over anything else is refused. -->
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

			<!-- Read only: the key is what a CRM sends, so it never changes. -->
			<div class="grid gap-1 text-sm">
				<span class="font-medium text-ink">{m.admin_label_key()}</span>
				<span class="font-mono" data-testid="label-key-shown">{data.label.key}</span>
				<span class="text-ink-muted">{m.admin_label_key_fixed()}</span>
			</div>

			<div class="flex flex-wrap items-center gap-3">
				<Button variant="primary" data-testid="label-save">{m.admin_save()}</Button>
				{#if form?.saved}
					<span role="status" data-testid="label-saved" class="text-sm text-ok">
						{m.admin_saved()}
					</span>
				{/if}
			</div>
		</div>
	</Panel>
</form>
