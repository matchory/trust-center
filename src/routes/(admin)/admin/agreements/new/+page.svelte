<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<PageHeader title={`${m.nav_agreements()} · ${m.admin_new()}`} />

<form method="POST" use:enhance={guardSubmit} class="grid max-w-lg gap-4">
	<Panel>
		<div class="grid gap-4">
			<Field label={m.admin_agreement_slug()}>
				<Input
					data-testid="agreement-slug"
					name="slug"
					required
					placeholder="mutual-nda"
					class="font-mono"
				/>
			</Field>

			{#if form?.field === 'slug'}
				<p data-testid="error-slug" class="text-sm text-danger">{m.admin_error_slug()}</p>
			{/if}

			<Button variant="primary" data-testid="agreement-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>
