<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '$lib/components/portal/ActionLink.svelte';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { localizePath, stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';

	// What answers an address no route matches (`/en/no-such-page`,
	// `/en/admin/typo`), and any error outside a group with its own page. Only
	// the root layout has run, so there is no portal navigation and no console
	// chrome: a signed-out visitor learns nothing about either. The root load
	// normally supplies the locale and branding; it is read defensively all the
	// same, because an error page that throws becomes the bare static fallback.
	type RootData = {
		locale?: string;
		branding?: {
			organizationName: string;
			logoStorageKey: string | null;
			darkLogoStorageKey: string | null;
		};
	};
	let data = $derived(page.data as RootData);
	let locale = $derived(
		data.locale ??
			stripLocale(page.url.pathname, COMPILED_LOCALES).locale ??
			COMPILED_LOCALES[0] ??
			'en'
	);
	let organizationName = $derived(data.branding?.organizationName ?? m.site_title());
	let hasLogo = $derived(Boolean(data.branding?.logoStorageKey));
	let hasDarkLogo = $derived(Boolean(data.branding?.darkLogoStorageKey));
	let notFound = $derived(page.status === 404);
	let title = $derived(notFound ? m.portal_error_not_found_title() : m.portal_error_title());
	// The console has no error page of its own, so its refusals land here too
	// ("The audit log is restricted to administrators."). A 4xx message is one a
	// route chose to say; a 5xx one is SvelteKit's "Internal Error", which says
	// less than the product's own sentence.
	let body = $derived(
		notFound
			? m.portal_error_not_found_body()
			: page.status < 500 && page.error?.message
				? page.error.message
				: m.portal_error_body()
	);
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="robots" content="noindex" />
	<link rel="stylesheet" href="/branding.css" />
</svelte:head>

<div data-testid="root-error" class="portal-shell flex min-h-screen flex-col bg-canvas text-ink">
	<header class="border-b border-line bg-canvas">
		<div class="mx-auto flex max-w-[1120px] items-center px-8 py-[18px] p-small">
			<a href={localizePath('/', locale)} class="flex min-w-0 items-center gap-3 text-ink">
				{#if hasLogo}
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
				{:else}
					<span class="min-w-0 p-group wrap-anywhere">{organizationName}</span>
				{/if}
			</a>
		</div>
	</header>

	<main id="content" class="mx-auto w-full max-w-[1120px] flex-1 px-8 py-12">
		<div class="max-w-[62ch] py-8">
			<h1 class="p-title">{title}</h1>
			<p class="mt-4 p-lead text-ink-muted">
				{body}
			</p>
			<div class="mt-8">
				<ActionLink href={localizePath('/', locale)} variant="outline" data-testid="root-error-back"
					>{m.portal_error_back()}</ActionLink
				>
			</div>
		</div>
	</main>
</div>
