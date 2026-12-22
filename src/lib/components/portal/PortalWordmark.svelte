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
	<!-- Capped in width, scaled to fit: an operator's logo can be any shape, and
	     a wide one at 20px tall pushed the request button and the menu off a
	     390px header row. -->
	<PortalLogo
		name={organizationName}
		{logoUrl}
		{darkLogoUrl}
		ground="page"
		class="h-5 w-auto max-w-36 object-contain object-left min-[900px]:max-w-60"
		testid="header-logo"
	/>
	<!-- Not on a phone, here and below: beside the request button and the menu it
	     left the name so little room that it broke between syllables. -->
	<span
		class="border-l border-line-strong pl-3 whitespace-nowrap text-ink-muted max-[479px]:hidden"
	>
		{m.site_title()}
	</span>
{:else}
	<span class="min-w-0 p-group wrap-anywhere">{organizationName}</span>
	<!-- An unnamed portal's stored name is the title; once is enough. -->
	{#if organizationName !== DEFAULT_ORGANIZATION_NAME}
		<span class="border-l border-line-strong pl-3 text-ink-muted max-[479px]:hidden">
			{m.site_title()}
		</span>
	{/if}
{/if}
