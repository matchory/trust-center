<script lang="ts">
	import { enhance } from '$app/forms';
	import AgreementBody from '$lib/components/AgreementBody.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={data.name}
	description={m.agreements_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<PageHeader size="lg" title={data.name} />

{#if !data.agreement}
	<p data-testid="agreement-unavailable" class="max-w-prose">
		{m.agreement_unavailable()}
	</p>
{:else}
	<!-- The same renderer the admin preview uses. A second implementation is how
	     the thing an operator approved and the thing a requester signs come to
	     differ. -->
	<!-- The test id lives on the renderer, not here: two elements carrying it
	     resolve to two matches and every assertion on it becomes ambiguous. -->
	<!-- An <article>, not a `Panel`: this is a self-contained document, and the
	     primitive renders a <section>. It borrows the panel's tokens instead. -->
	<article class="max-w-prose rounded-md border border-line bg-panel p-6">
		<AgreementBody root={data.agreement.root} />
	</article>

	<form method="POST" use:enhance class="mt-6 max-w-prose space-y-4">
		<!-- What was rendered, carried back so the record pins the bytes this
		     person actually saw rather than whatever is current at POST time. -->
		<input type="hidden" name="versionId" value={data.agreement.versionId} />
		<input type="hidden" name="sha256" value={data.agreement.sha256} />

		<!-- §10.2: versioned with the application, above the button and outside
		     the body. An operator authoring their own agreement will not include
		     it and nothing would check, so putting it in the template body would
		     evaporate the guarantee for every deployment but ours. -->
		<p data-testid="agreement-erasure-notice" class="text-base text-ink-muted">
			{m.agreement_erasure_notice()}
		</p>

		<Field label={m.agreement_typed_name()}>
			<Input name="typedName" required autocomplete="name" data-testid="agreement-typed-name" />
		</Field>

		<!-- Not `Field`'s `error`: each of these carries its own test id, and the
		     three are alternatives rather than one message. -->
		{#if form?.moved}
			<p data-testid="agreement-moved" class="text-base text-danger">{m.agreement_moved()}</p>
		{:else if form?.nameRequired}
			<p data-testid="agreement-name-required" class="text-base text-danger">
				{m.agreement_typed_name_required()}
			</p>
		{:else if form?.failed}
			<p data-testid="agreement-error" class="text-base text-danger">{m.agreement_unavailable()}</p>
		{/if}

		<Button type="submit" variant="primary" data-testid="agreement-accept">
			{m.agreement_accept()}
		</Button>
	</form>
{/if}
