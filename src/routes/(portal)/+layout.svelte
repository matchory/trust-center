<script lang="ts">
	import LocaleSwitcher from '$lib/components/portal/LocaleSwitcher.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { PORTAL_SECTIONS } from '$lib/portal/sections';
	import { m } from '$lib/paraglide/messages.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="stylesheet" href="/branding.css" />
	{#if data.branding.logoStorageKey}
		<link rel="icon" href="/api/branding/logo" />
	{/if}
</svelte:head>

<!-- `portal-shell` is the hook app.css hangs `color-scheme` and the focus ring
     on, which is also why the skip link lives inside it rather than beside it.
     The colours themselves are plain token utilities now: /branding.css
     redirects the light ramp's canvas and ink at the operator's two colours
     and overrides both accent ramps with one derived from their primary, so
     this markup neither names --tc-* nor needs to know an operator exists.
     Dark mode is the token layer's, deliberately — see brandingCss(). -->
<div class="portal-shell min-h-screen bg-canvas text-ink">
	<!-- Tailwind preflight makes `a` inherit colour, so without an explicit
	     colour pair this went to ~1.05:1 against a hardcoded white background
	     under OS dark mode — the keyboard affordance disappeared for every
	     dark-mode visitor. focus:bg-panel/focus:text-ink track the theme in both
	     directions instead. -->
	<a
		data-testid="skip-to-content"
		href="#content"
		class="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:text-ink focus:shadow"
	>
		{m.portal_skip_to_content()}
	</a>

	<header class="border-b border-line bg-panel">
		<div class="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-3 px-6 py-4">
			<a
				href={localizePath('/', data.locale)}
				class="flex items-center gap-2 text-xl font-semibold tracking-tight"
			>
				{#if data.branding.logoStorageKey}
					<img src="/api/branding/logo" alt={data.branding.organizationName} class="h-8 w-auto" />
				{:else}
					{data.branding.organizationName}
				{/if}
			</a>

			<nav
				class="flex flex-wrap items-center gap-4 text-base"
				aria-label={data.branding.organizationName}
			>
				{#each PORTAL_SECTIONS as section (section.path)}
					<a
						href={localizePath(section.path, data.locale)}
						data-testid="nav-{section.path.slice(1)}"
						class="text-ink-muted hover:text-ink">{section.label()}</a
					>
				{/each}
			</nav>

			<div class="ml-auto">
				<LocaleSwitcher locales={data.locales} current={data.locale} />
			</div>
		</div>
	</header>

	<main id="content" class="mx-auto max-w-5xl px-6 py-12">
		{@render children()}
	</main>

	<footer
		data-testid="portal-footer"
		class="mt-16 border-t border-line bg-panel px-6 py-8 text-base text-ink-muted"
	>
		<div class="mx-auto flex max-w-5xl flex-wrap items-center gap-4">
			<span>{data.branding.organizationName}</span>
			{#if data.branding.imprintUrl}
				<a href={data.branding.imprintUrl} rel="noreferrer noopener external" class="underline"
					>{m.portal_imprint()}</a
				>
			{/if}
			{#if data.branding.privacyUrl}
				<a href={data.branding.privacyUrl} rel="noreferrer noopener external" class="underline"
					>{m.portal_privacy()}</a
				>
			{/if}
			<a data-testid="admin-link-label" href={localizePath('/admin', data.locale)}>
				{m.nav_admin()}
			</a>
			<a data-testid="sign-in" href="/auth/login" class="underline">{m.admin_sign_in()}</a>
		</div>
	</footer>
</div>
