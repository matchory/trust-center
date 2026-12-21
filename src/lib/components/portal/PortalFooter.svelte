<script lang="ts">
	import PortalLogo from '#lib/components/portal/PortalLogo.svelte';
	import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		locale,
		organizationName,
		logoUrl,
		darkLogoUrl,
		imprintUrl,
		privacyUrl,
		securityContactEmail,
		vulnerabilityPolicyUrl,
		statusPageUrl,
		subscribe = true
	}: {
		locale: string;
		organizationName: string;
		logoUrl: string | null;
		darkLogoUrl: string | null;
		imprintUrl: string | null;
		privacyUrl: string | null;
		securityContactEmail: string | null;
		vulnerabilityPolicyUrl: string | null;
		statusPageUrl: string | null;
		/** False without a mail server: a subscription could never be confirmed. */
		subscribe?: boolean;
	} = $props();

	const LINK = 'hover:underline hover:underline-offset-4';
</script>

<!-- A dark ground in both schemes (the ink colour in light, the muted panel in
     dark; spec §6.1), so the logo is the dark-ground one, or the light one on a
     light chip, never a dark wordmark straight on the ground. -->
<footer data-testid="portal-footer" class="p-footer p-small mt-[72px]">
	<div class="mx-auto flex max-w-[1120px] flex-wrap items-center gap-x-6 gap-y-4 px-8 py-7">
		{#if darkLogoUrl || logoUrl}
			<PortalLogo
				name={organizationName}
				{logoUrl}
				{darkLogoUrl}
				ground="dark"
				class="h-[17px] w-auto"
				testid="footer-logo"
			/>
		{:else}
			<!-- Free text: a long word wraps rather than widening the page. -->
			<span class="min-w-0 font-semibold wrap-anywhere">{organizationName}</span>
		{/if}
		{#if darkLogoUrl || logoUrl || organizationName !== DEFAULT_ORGANIZATION_NAME}
			<span>{m.site_title()}</span>
		{/if}

		<ul class="p-noprint flex flex-wrap gap-x-[22px] gap-y-2 min-[900px]:ml-auto">
			{#if imprintUrl}
				<li>
					<a href={imprintUrl} rel="noreferrer noopener external" class={LINK}>
						{m.portal_imprint()}
					</a>
				</li>
			{/if}
			{#if privacyUrl}
				<li>
					<a href={privacyUrl} rel="noreferrer noopener external" class={LINK}>
						{m.portal_privacy()}
					</a>
				</li>
			{/if}
			{#if securityContactEmail}
				<li>
					<a
						data-testid="footer-security"
						href={vulnerabilityPolicyUrl ?? `mailto:${securityContactEmail}`}
						rel={vulnerabilityPolicyUrl ? 'noreferrer noopener external' : undefined}
						class={LINK}
					>
						{m.portal_footer_security()}
					</a>
				</li>
			{/if}
			{#if statusPageUrl}
				<li>
					<a
						data-testid="footer-status"
						href={statusPageUrl}
						rel="noreferrer noopener external"
						class={LINK}
					>
						{m.portal_footer_status()}
					</a>
				</li>
			{/if}
			{#if subscribe}
				<li>
					<a data-testid="footer-subscribe" href={localizePath('/subscribe', locale)} class={LINK}>
						{m.portal_footer_subscribe()}
					</a>
				</li>
			{/if}
		</ul>
	</div>
</footer>
