<script lang="ts">
	import PortalLogo from '#lib/components/portal/PortalLogo.svelte';
	import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';

	// The portal's name block, the logo or the organisation's name with the
	// product's, shared by the header and the root error page so a visitor who
	// lands on an error sees the same mark the portal draws. The caller wraps it
	// in its link.
	let {
		organizationName,
		logoUrl,
		darkLogoUrl
	}: { organizationName: string; logoUrl: string | null; darkLogoUrl: string | null } = $props();
</script>

{#if logoUrl}
	<PortalLogo
		name={organizationName}
		{logoUrl}
		{darkLogoUrl}
		ground="page"
		class="h-5 w-auto"
		testid="header-logo"
	/>
	<span class="border-l border-line-strong pl-3 text-ink-muted">{m.site_title()}</span>
{:else}
	<span class="min-w-0 p-group wrap-anywhere">{organizationName}</span>
	<!-- An unnamed portal's stored name is the title; once is enough. -->
	{#if organizationName !== DEFAULT_ORGANIZATION_NAME}
		<span class="border-l border-line-strong pl-3 text-ink-muted">{m.site_title()}</span>
	{/if}
{/if}
