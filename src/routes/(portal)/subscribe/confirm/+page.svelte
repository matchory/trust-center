<script lang="ts">
	import { enhance } from '$app/forms';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<!-- `noindex` comes only from this component — the portal layout emits no
     default robots directive — and without it this page would carry none at
     all. It is reachable only with a token, but mail scanners fetch these URLs
     by design (P4.3), and some index what they fetch. The form at
     /subscribe is indexable; this page and /subscribe/manage are the two that
     are not. -->
<Seo
	baseUrl={data.baseUrl}
	title={m.confirm_title()}
	description={m.confirm_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

{#if form?.confirmed}
	<PageHeader size="lg" title={m.confirm_done_title()} />
	<p data-testid="confirm-done" class="max-w-prose">{m.confirm_done_body()}</p>
{:else}
	<PageHeader size="lg" title={m.confirm_title()} description={m.confirm_intro()} />

	{#if form?.expired}
		<p data-testid="confirm-expired" class="mb-4 text-base text-danger">{m.confirm_expired()}</p>
	{/if}

	<form method="POST" use:enhance>
		<input type="hidden" name="token" value={data.token} />
		<Button type="submit" variant="primary" data-testid="confirm-submit"
			>{m.confirm_button()}</Button
		>
	</form>
{/if}
