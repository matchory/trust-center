<script lang="ts">
	import { enhance } from '$app/forms';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_branding()} />

<form method="POST" enctype="multipart/form-data" use:enhance class="grid max-w-lg gap-4">
	<Panel>
		<div class="grid gap-4">
			<Field label={m.admin_organization_name()}>
				<Input
					data-testid="branding-organization-name"
					name="organizationName"
					value={data.branding.organizationName}
					required
				/>
			</Field>

			<Field label={m.admin_color_primary()}>
				<input
					type="color"
					data-testid="branding-primary-color"
					name="primaryColor"
					value={data.branding.primaryColor}
					class="h-9 w-16 rounded border border-line"
				/>
			</Field>

			<Field label={m.admin_color_surface()}>
				<input
					type="color"
					name="surfaceColor"
					value={data.branding.surfaceColor}
					class="h-9 w-16 rounded border border-line"
				/>
			</Field>

			<Field label={m.admin_color_ink()}>
				<input
					type="color"
					name="inkColor"
					value={data.branding.inkColor}
					class="h-9 w-16 rounded border border-line"
				/>
			</Field>

			<Field label={m.admin_logo()}>
				<input
					type="file"
					data-testid="branding-logo"
					name="logo"
					accept="image/png,image/svg+xml,image/webp"
				/>
			</Field>

			<Field label={m.portal_imprint()}>
				<Input type="url" name="imprintUrl" value={data.branding.imprintUrl ?? ''} />
			</Field>

			<Field label={m.portal_privacy()}>
				<Input type="url" name="privacyUrl" value={data.branding.privacyUrl ?? ''} />
			</Field>

			<Field label={m.admin_contact_email()}>
				<Input type="email" name="contactEmail" value={data.branding.contactEmail ?? ''} />
			</Field>

			{#if form?.message}
				<p data-testid="branding-error" class="text-sm text-danger">{form.message}</p>
			{/if}

			<Button variant="primary" data-testid="branding-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>
