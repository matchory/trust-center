<script lang="ts">
	import FieldError from '#lib/components/portal/FieldError.svelte';
	import { enhance } from '$app/forms';
	import { ArrowLeft } from '@lucide/svelte';
	import AgreementBody from '#lib/components/AgreementBody.svelte';
	import PortalField from '#lib/components/portal/PortalField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { PAGE_HEADER, PORTAL_INPUT_CLASS } from '#lib/components/portal/styles.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A readable measure for a contract: about 68 characters a line.
	const MEASURE = 'max-w-[68ch]';
</script>

<Seo
	baseUrl={data.baseUrl}
	title={data.name}
	description={data.name}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<header class={PAGE_HEADER}>
	<!-- The way back to the documents this agreement opens; nothing in the
	     navigation is current inside /access. -->
	<a
		href={localizePath('/access', data.locale)}
		data-testid="agreement-back"
		class="mb-3 inline-flex items-center gap-1 p-small p-link"
	>
		<ArrowLeft size={16} aria-hidden="true" />{m.portal_access_title()}
	</a>
	<h1 class="p-title {MEASURE}">{data.name}</h1>
</header>

{#if !data.agreement}
	<p data-testid="agreement-unavailable" class="{MEASURE} p-lead text-ink-muted">
		{m.agreement_unavailable()}
	</p>
{:else}
	<!-- The same renderer the admin preview uses. A second implementation is how
	     the thing an operator approved and the thing a requester signs come to
	     differ. The test id lives on the renderer, not here: two elements
	     carrying it resolve to two matches. An <article>, not a panel component:
	     this is a self-contained document. -->
	<article class="p-card {MEASURE} bg-panel px-8 py-7 p-body">
		<AgreementBody root={data.agreement.root} />
	</article>

	<form method="POST" use:enhance class="mt-10 grid {MEASURE} gap-5">
		<!-- What was rendered, carried back so the record pins the bytes this
		     person actually saw rather than whatever is current at POST time. -->
		<input type="hidden" name="versionId" value={data.agreement.versionId} />
		<input type="hidden" name="sha256" value={data.agreement.sha256} />

		<!-- §10.2: versioned with the application, above the button and outside
		     the body. An operator authoring their own agreement will not include
		     it and nothing would check, so putting it in the template body would
		     evaporate the guarantee for every deployment but ours. It is also the
		     sentence that says what accepting records. -->
		<p data-testid="agreement-erasure-notice" class="p-small text-ink-muted">
			{m.agreement_erasure_notice()}
		</p>

		<div class="max-w-[420px]">
			<PortalField
				label={m.agreement_typed_name()}
				error={form?.nameRequired
					? m.agreement_typed_name_required()
					: form?.nameControl
						? m.portal_error_control_characters()
						: null}
				errorTestid="agreement-name-required"
			>
				{#snippet children({ id, describedBy, invalid })}
					<input
						{id}
						name="typedName"
						required
						value={data.requester?.name ?? ''}
						autocomplete="name"
						aria-describedby={describedBy}
						aria-invalid={invalid ? 'true' : undefined}
						data-testid="agreement-typed-name"
						class={PORTAL_INPUT_CLASS}
					/>
				{/snippet}
			</PortalField>
		</div>

		<!-- Form-level, not the field's: the text moved, or the record could not
		     be made. Each keeps its own test id. -->
		{#if form?.moved}
			<FieldError data-testid="agreement-moved">
				{m.agreement_moved()}
			</FieldError>
		{:else if form?.failed && !form?.nameRequired && !form?.nameControl}
			<FieldError data-testid="agreement-error">
				{m.agreement_unavailable()}
			</FieldError>
		{/if}

		<div>
			<Button type="submit" variant="action" data-testid="agreement-accept">
				{m.portal_agreement_accept()}
			</Button>
		</div>
	</form>
{/if}
