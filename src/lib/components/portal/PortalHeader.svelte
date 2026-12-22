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
		hasLogo,
		hasDarkLogo,
		requesterEmail
	}: {
		locale: string;
		locales: readonly string[];
		sections: readonly PortalSectionKey[];
		organizationName: string;
		hasLogo: boolean;
		hasDarkLogo: boolean;
		requesterEmail: string | null;
	} = $props();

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
		<a href={localizePath('/', locale)} class="flex min-w-0 items-center gap-3 text-ink">
			{#if hasLogo}
				<PortalLogo
					name={organizationName}
					{hasLogo}
					{hasDarkLogo}
					ground="page"
					class="h-5 w-auto"
					testid="header-logo"
				/>
				<span class="border-l border-line-strong pl-3 text-ink-muted">{m.site_title()}</span>
			{:else}
				<span class="min-w-0 p-group wrap-anywhere">{organizationName}</span>
				{#if organizationName !== DEFAULT_ORGANIZATION_NAME}
					<span class="border-l border-line-strong pl-3 text-ink-muted">{m.site_title()}</span>
				{/if}
			{/if}
		</a>

		<!-- The 4px padding keeps the focus ring inside the scroll box. The handler is for
		     Chromium, which does not scroll to a focused link that is partly in view. -->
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
			{:else if path !== '/request'}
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
