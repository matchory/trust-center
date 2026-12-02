<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '$lib/components/portal/ActionLink.svelte';
	import LocaleSwitcher from '$lib/components/portal/LocaleSwitcher.svelte';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { localizePath, stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { presentPortalSections, type PortalSectionKey } from '$lib/portal/sections';

	let {
		locale,
		locales,
		sections,
		organizationName,
		hasLogo,
		hasDarkLogo
	}: {
		locale: string;
		locales: readonly string[];
		sections: readonly PortalSectionKey[];
		organizationName: string;
		hasLogo: boolean;
		hasDarkLogo: boolean;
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
		<a href={localizePath('/', locale)} class="flex items-center gap-3 text-ink">
			{#if hasLogo}
				<!-- The swap is the browser's, by media query: the portal follows
				     `prefers-color-scheme` and nothing else, so it needs no script and
				     no cookie (spec §4.4). Without a dark-ground logo the light one
				     goes on a light chip in dark mode, so a dark wordmark never sits
				     on a dark ground. -->
				<picture>
					{#if hasDarkLogo}
						<source media="(prefers-color-scheme: dark)" srcset="/api/branding/logo-dark" />
					{/if}
					<img
						data-testid="header-logo"
						src="/api/branding/logo"
						alt={organizationName}
						class="block h-5 w-auto{hasDarkLogo ? '' : ' p-logo-chip-dark'}"
					/>
				</picture>
				<span class="border-l border-line-strong pl-3 text-ink-muted">{m.site_title()}</span>
			{:else}
				<span class="p-group">{organizationName}</span>
				<!-- The stored default name is these same words; once is enough. -->
				{#if organizationName !== m.site_title()}
					<span class="border-l border-line-strong pl-3 text-ink-muted">{m.site_title()}</span>
				{/if}
			{/if}
		</a>

		<nav aria-label={m.portal_nav_label()} class="p-noprint">
			<ul class="flex flex-wrap gap-x-[22px] gap-y-1">
				<li>
					<a
						href={localizePath('/', locale)}
						data-testid="nav-overview"
						aria-current={isCurrent('/') ? 'page' : undefined}
						class={NAV_LINK}>{m.nav_overview()}</a
					>
				</li>
				{#each presentPortalSections(sections) as section (section.key)}
					<li>
						<a
							href={localizePath(section.path, locale)}
							data-testid="nav-{section.key}"
							aria-current={isCurrent(section.path) ? 'page' : undefined}
							class={NAV_LINK}>{section.label()}</a
						>
					</li>
				{/each}
			</ul>
		</nav>

		<div class="p-noprint flex items-center gap-4 min-[900px]:ml-auto">
			<LocaleSwitcher {locales} current={locale} />
			<!-- Not on the request page itself, where it would link to where the
			     visitor already is. -->
			{#if path !== '/request'}
				<ActionLink
					href={localizePath('/request', locale)}
					variant="action"
					data-testid="header-request-access">{m.documents_request_access()}</ActionLink
				>
			{/if}
		</div>
	</div>
</header>
