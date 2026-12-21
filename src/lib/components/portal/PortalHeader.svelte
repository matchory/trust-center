<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import LocaleSwitcher from '#lib/components/portal/LocaleSwitcher.svelte';
	import PortalLogo from '#lib/components/portal/PortalLogo.svelte';
	import { DEFAULT_ORGANIZATION_NAME } from '#lib/content-types.ts';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { presentPortalSections, type PortalSectionKey } from '#lib/portal/sections.ts';

	let {
		locale,
		locales,
		sections,
		organizationName,
		logoUrl,
		darkLogoUrl,
		requesterEmail,
		canRequest
	}: {
		locale: string;
		locales: readonly string[];
		sections: readonly PortalSectionKey[];
		organizationName: string;
		logoUrl: string | null;
		darkLogoUrl: string | null;
		/**
		 * Inside `/access` only, from that subtree's own layout data: the portal's
		 * layout load reads nothing about a visitor, and a public page never has a
		 * requester, because the cookie is scoped to `/{locale}/access`.
		 */
		requesterEmail: string | null;
		/** Whether any gated document is published, so a request could ask for something. */
		canRequest: boolean;
	} = $props();

	// Locale-free, because reroute strips the prefix and `/de/documents` is not
	// a route id. The overview matches only exactly, or it would be current on
	// every page.
	let path = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	const isCurrent = (target: string) =>
		target === '/' ? path === '/' : path === target || path.startsWith(`${target}/`);

	const NAV_LINK =
		'block border-b-2 border-transparent py-1 text-ink-muted hover:text-ink aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-ink';
</script>

<header class="border-b border-line bg-canvas">
	<div
		class="mx-auto flex max-w-[1120px] flex-wrap items-center gap-x-7 gap-y-3 px-8 py-[18px] p-small"
	>
		<!-- `min-w-0` and `wrap-anywhere` below: an organisation name is the
		     operator's free text, and one long word must wrap rather than widen the
		     page at 390px. -->
		<a href={localizePath('/', locale)} class="flex min-w-0 items-center gap-3 text-ink">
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
		</a>

		<!-- Below 900px one strip that scrolls sideways, as the console's navigation
		     does (console spec §7.4), rather than wrapping into two or three rows
		     above the page title; no menu button (spec §6.1). Every entry is a
		     link, so Tab reaches each and the browser scrolls it into view. The
		     strip is padded and pulled out by the same 4px so the focus ring
		     (2px, offset 2px) is not clipped by the scroll box, with the text
		     still aligned to the name above it. Chromium does not scroll a
		     focused link that is partly in view, so Tab could land on a link
		     with a sliver showing: the focus handler brings it fully in. -->
		<nav
			aria-label={m.portal_nav_label()}
			onfocusin={(event) =>
				(event.target as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' })}
			class="portal-nav p-noprint -mx-1 w-[calc(100%+0.5rem)] overflow-x-auto p-1
				min-[900px]:mx-0 min-[900px]:w-auto min-[900px]:overflow-visible min-[900px]:p-0"
		>
			<ul class="flex gap-x-[22px] gap-y-1 whitespace-nowrap min-[900px]:flex-wrap">
				<li>
					<a
						href={localizePath('/', locale)}
						data-testid="nav-overview"
						aria-current={isCurrent('/') ? 'page' : undefined}
						class={NAV_LINK}
					>
						{m.nav_overview()}
					</a>
				</li>
				{#each presentPortalSections(sections) as section (section.key)}
					<li>
						<a
							href={localizePath(section.path, locale)}
							data-testid="nav-{section.key}"
							aria-current={isCurrent(section.path) ? 'page' : undefined}
							class={NAV_LINK}
						>
							{section.label()}
						</a>
					</li>
				{/each}
			</ul>
		</nav>

		<div class="p-noprint flex flex-wrap items-center gap-x-4 gap-y-2 min-[900px]:ml-auto">
			<LocaleSwitcher {locales} current={locale} />
			{#if requesterEmail}
				<!-- Who is signed in, and the way out, where the main button would be:
				     somebody holding documents is past asking for access (P4). A plain
				     POST to an endpoint, so signing out works without script and after
				     the session it ends has already lapsed. -->
				<span data-testid="access-identity" class="min-w-0 break-all text-ink-muted">
					<span class="sr-only">{m.portal_access_signed_in_as()}</span>
					{requesterEmail}
				</span>
				<form method="POST" action={localizePath('/access/logout', locale)}>
					<button
						type="submit"
						data-testid="access-sign-out"
						class="p-link cursor-pointer py-1 whitespace-nowrap"
					>
						{m.access_sign_out()}
					</button>
				</form>
			{:else if path !== '/request' && canRequest}
				<!-- Not on the request page itself, where it would link to where the
				     visitor already is, and not when nothing gated is published: a
				     request would then be filed, confirmed and approved for nothing. -->
				<ActionLink
					href={localizePath('/request', locale)}
					variant="action"
					data-testid="header-request-access"
				>
					{m.documents_request_access()}
				</ActionLink>
			{/if}
		</div>
	</div>
</header>
