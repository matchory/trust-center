<script lang="ts">
	import PortalLogo from '#lib/components/portal/PortalLogo.svelte';
	import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
	import { m } from '#lib/paraglide/messages.js';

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
		class="h-5 w-auto max-w-36 object-contain object-left min-[900px]:max-w-60"
		testid="header-logo"
	/>
	<span
		class="border-l border-line-strong pl-3 whitespace-nowrap text-ink-muted max-[479px]:hidden"
	>
		{m.site_title()}
	</span>
{:else}
	<span class="min-w-0 p-group wrap-anywhere">{organizationName}</span>
	{#if organizationName !== DEFAULT_ORGANIZATION_NAME}
		<span class="border-l border-line-strong pl-3 text-ink-muted max-[479px]:hidden">
			{m.site_title()}
		</span>
	{/if}
{/if}
