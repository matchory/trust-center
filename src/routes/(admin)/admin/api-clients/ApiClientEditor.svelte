<script lang="ts">
	import ApiClientScopes from '#lib/components/admin/ApiClientScopes.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { page } from '$app/state';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ComponentProps } from 'svelte';
	import type { Scope } from '#lib/scopes.ts';

	let {
		title,
		action,
		saveLabel,
		principal = null,
		coverage,
		labels,
		form
	}: {
		title: string;
		action: string;
		saveLabel: string;
		principal?: {
			name: string;
			description: string;
			scopes: readonly Scope[];
			labelIds: readonly string[];
			updatedAt: Date;
		} | null;
		coverage: ComponentProps<typeof ApiClientScopes>['coverage'];
		labels: ComponentProps<typeof ApiClientScopes>['labels'];
		form: { field?: string; message?: string } | null;
	} = $props();

	const fieldLabels = {
		name: m.admin_api_client_name(),
		description: m.admin_api_client_description(),
		scopes: m.admin_api_client_access(),
		confirmStrong: m.admin_api_client_access(),
		labelIds: m.admin_token_labels()
	};
</script>

<StaleNotice {form} />

<EditorShell
	{title}
	meta={null}
	portalHref={null}
	formId="api-client-form"
	{action}
	version={principal?.updatedAt}
	{fieldLabels}
	{saveLabel}
>
	{#snippet main()}
		<div class="grid grid-cols-1 items-start gap-6 xl:grid-cols-[22rem_minmax(0,1fr)]">
			<Panel title={m.admin_api_client_details()}>
				<div class="grid gap-4">
					<Field
						label={m.admin_api_client_name()}
						error={form?.field === 'name' ? m.admin_error_required() : null}
						errorTestId="error-name"
					>
						<Input
							data-testid="api-client-name"
							name="name"
							required
							maxlength={100}
							value={principal?.name ?? ''}
						/>
					</Field>
					<Field label={m.admin_api_client_description()}>
						<Textarea
							data-testid="api-client-description"
							name="description"
							maxlength={500}
							rows={3}
							value={principal?.description ?? ''}
						/>
					</Field>
				</div>
			</Panel>

			<Panel
				title={m.admin_api_client_access()}
				help={principal && {
					title: m.admin_api_client_access_help_title(),
					body: m.admin_api_client_scopes_hint()
				}}
			>
				<ApiClientScopes
					{coverage}
					selected={principal?.scopes}
					{labels}
					selectedLabels={principal?.labelIds}
					labelsHref={localizePath('/admin/labels', page.data.locale)}
					error={form?.field === 'scopes' ? m.admin_api_client_strong_unconfirmed() : null}
				/>
			</Panel>
		</div>
	{/snippet}
</EditorShell>
