<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import AgreementBody from '$lib/components/AgreementBody.svelte';
	import PortalField from '$lib/components/portal/PortalField.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import { PORTAL_INPUT_CLASS } from '$lib/components/portal/styles';
	import Button from '$lib/components/ui/Button.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A readable measure for a contract: about 68 characters a line.
	const MEASURE = 'max-w-[68ch]';
</script>

<Seo
	baseUrl={data.baseUrl}
	title={data.name}
	description={m.portal_agreement_list_lead()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<header class="pt-4 pb-8">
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
				error={form?.nameRequired ? m.agreement_typed_name_required() : null}
				errorTestid="agreement-name-required"
			>
				{#snippet children({ id, describedBy, invalid })}
					<input
						{id}
						name="typedName"
						required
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
			<p data-testid="agreement-moved" class="flex items-center gap-1.5 p-small text-danger">
				<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
				{m.agreement_moved()}
			</p>
		{:else if form?.failed && !form?.nameRequired}
			<p data-testid="agreement-error" class="flex items-center gap-1.5 p-small text-danger">
				<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
				{m.agreement_unavailable()}
			</p>
		{/if}

		<div>
			<Button type="submit" variant="action" data-testid="agreement-accept">
				{m.portal_agreement_accept()}
			</Button>
		</div>
	</form>
{/if}
