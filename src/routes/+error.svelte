<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import PortalLogo from '#lib/components/portal/PortalLogo.svelte';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { documentTitle } from '#lib/document-title.ts';
	import { m } from '#lib/paraglide/messages.js';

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
			hasLogo: boolean;
			hasDarkLogo: boolean;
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
	let hasLogo = $derived(data.branding?.hasLogo ?? false);
	let hasDarkLogo = $derived(data.branding?.hasDarkLogo ?? false);
	let notFound = $derived(page.status === 404);
	// A sign-in that ended without a session (`/auth/sso/failed`). The way out is
	// another attempt, so that is the first action offered.
	let signInFailed = $derived(page.error?.code === 'sign-in-failed');
	let title = $derived(
		signInFailed
			? m.auth_failed_title()
			: notFound
				? m.portal_error_not_found_title()
				: m.portal_error_title()
	);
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
	<title>{documentTitle(title, organizationName)}</title>
	<meta name="robots" content="noindex" />
	<link rel="stylesheet" href="/branding.css" />
</svelte:head>

<div data-testid="root-error" class="portal-shell flex min-h-screen flex-col bg-canvas text-ink">
	<header class="border-b border-line bg-canvas">
		<div class="mx-auto flex max-w-[1120px] items-center px-8 py-[18px] p-small">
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
			<div class="mt-8 flex flex-wrap gap-3">
				{#if signInFailed}
					<!-- The login endpoint is unprefixed: its flow cookies are scoped to `/auth`. -->
					<ActionLink
						href="/auth/sso/login"
						variant="action"
						data-sveltekit-reload=""
						data-testid="root-error-sign-in"
					>
						{m.auth_failed_again()}
					</ActionLink>
				{/if}
				<ActionLink
					href={localizePath('/', locale)}
					variant="outline"
					data-testid="root-error-back"
				>
					{m.portal_error_back()}
				</ActionLink>
			</div>
		</div>
	</main>
</div>
