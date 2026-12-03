<script lang="ts">
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';

	let {
		locale,
		organizationName,
		hasLogo,
		hasDarkLogo,
		imprintUrl,
		privacyUrl,
		securityContactEmail,
		vulnerabilityPolicyUrl,
		statusPageUrl
	}: {
		locale: string;
		organizationName: string;
		hasLogo: boolean;
		hasDarkLogo: boolean;
		imprintUrl: string | null;
		privacyUrl: string | null;
		securityContactEmail: string | null;
		vulnerabilityPolicyUrl: string | null;
		statusPageUrl: string | null;
	} = $props();

	const LINK = 'hover:underline hover:underline-offset-4';
</script>

<!-- A dark ground in both schemes (the ink colour in light, the muted panel in
     dark; spec §6.1), so the logo is the dark-ground one, or the light one on a
     light chip, never a dark wordmark straight on the ground. -->
<footer data-testid="portal-footer" class="p-footer p-small mt-[72px]">
	<div class="mx-auto flex max-w-[1120px] flex-wrap items-center gap-x-6 gap-y-4 px-8 py-7">
		{#if hasDarkLogo}
			<img
				data-testid="footer-logo"
				src="/api/branding/logo-dark"
				alt={organizationName}
				class="block h-[17px] w-auto"
			/>
		{:else if hasLogo}
			<img
				data-testid="footer-logo"
				src="/api/branding/logo"
				alt={organizationName}
				class="p-logo-chip block h-[17px] w-auto"
			/>
		{:else}
			<!-- Free text: a long word wraps rather than widening the page. -->
			<span class="min-w-0 font-semibold wrap-anywhere">{organizationName}</span>
		{/if}
		{#if hasDarkLogo || hasLogo || organizationName !== m.site_title()}
			<span>{m.site_title()}</span>
		{/if}

		<ul class="p-noprint flex flex-wrap gap-x-[22px] gap-y-2 min-[900px]:ml-auto">
			{#if imprintUrl}
				<li>
					<a href={imprintUrl} rel="noreferrer noopener external" class={LINK}
						>{m.portal_imprint()}</a
					>
				</li>
			{/if}
			{#if privacyUrl}
				<li>
					<a href={privacyUrl} rel="noreferrer noopener external" class={LINK}
						>{m.portal_privacy()}</a
					>
				</li>
			{/if}
			{#if securityContactEmail}
				<li>
					<a
						data-testid="footer-security"
						href={vulnerabilityPolicyUrl ?? `mailto:${securityContactEmail}`}
						rel={vulnerabilityPolicyUrl ? 'noreferrer noopener external' : undefined}
						class={LINK}>{m.portal_footer_security()}</a
					>
				</li>
			{/if}
			{#if statusPageUrl}
				<li>
					<a
						data-testid="footer-status"
						href={statusPageUrl}
						rel="noreferrer noopener external"
						class={LINK}>{m.portal_footer_status()}</a
					>
				</li>
			{/if}
			<li>
				<a data-testid="footer-subscribe" href={localizePath('/subscribe', locale)} class={LINK}
					>{m.portal_footer_subscribe()}</a
				>
			</li>
		</ul>
	</div>
</footer>
