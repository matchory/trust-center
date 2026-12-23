<script lang="ts">
	import { page } from '$app/state';
	import PortalFooter from '#lib/components/portal/PortalFooter.svelte';
	import PortalHeader from '#lib/components/portal/PortalHeader.svelte';
	import StaffBar from '#lib/components/portal/StaffBar.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="stylesheet" href="/branding.css" />
	{#if data.branding.logoUrl}
		<link rel="icon" href={data.branding.logoUrl} />
	{/if}
</svelte:head>

<div class="portal-shell flex min-h-screen flex-col bg-canvas text-ink">
	<a
		data-testid="skip-to-content"
		href="#content"
		class="p-noprint sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:text-ink focus:shadow"
	>
		{m.portal_skip_to_content()}
	</a>

	{#if data.staffEmail}
		<StaffBar email={data.staffEmail} locale={data.locale} />
	{/if}

	<PortalHeader
		locale={data.locale}
		locales={data.locales}
		sections={data.sections}
		hasGatedDocuments={data.hasGatedDocuments}
		organizationName={data.branding.organizationName}
		logoUrl={data.branding.logoUrl}
		darkLogoUrl={data.branding.darkLogoUrl}
		requesterEmail={page.data.requester?.email ?? null}
	/>

	<main id="content" class="mx-auto w-full max-w-[1120px] flex-1 px-8 py-12">
		{@render children()}
	</main>

	<PortalFooter
		locale={data.locale}
		organizationName={data.branding.organizationName}
		logoUrl={data.branding.logoUrl}
		darkLogoUrl={data.branding.darkLogoUrl}
		imprintUrl={data.branding.imprintUrl}
		privacyUrl={data.branding.privacyUrl}
		securityContactEmail={data.branding.securityContactEmail}
		vulnerabilityPolicyUrl={data.branding.vulnerabilityPolicyUrl}
		statusPageUrl={data.branding.statusPageUrl}
		subscribe={!data.mailOff && data.topics.length > 0}
	/>
</div>
