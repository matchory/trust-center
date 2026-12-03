<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '$lib/components/portal/ActionLink.svelte';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { localizePath, stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';

	// Rendered inside the portal layout, so the visitor keeps the navigation and
	// the way to ask for access; an absent section answers 404 here (spec §6.1).
	let notFound = $derived(page.status === 404);
	// 429 on the search route is its limiter. Keyed on the route as well as the
	// status, so a 429 from some other page load later shows the generic message.
	let throttled = $derived(
		page.status === 429 &&
			stripLocale(page.url.pathname, COMPILED_LOCALES).path.replace(/\/$/, '') === '/search'
	);
	let title = $derived(
		throttled
			? m.portal_search_throttled_title()
			: notFound
				? m.portal_error_not_found_title()
				: m.portal_error_title()
	);
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div data-testid="portal-error" class="max-w-[62ch] py-8">
	<h1 class="p-title">{title}</h1>
	<p class="p-lead mt-4 text-ink-muted" data-testid={throttled ? 'search-throttled' : undefined}>
		{throttled
			? m.portal_search_throttled()
			: notFound
				? m.portal_error_not_found_body()
				: m.portal_error_body()}
	</p>
	<div class="mt-8">
		<ActionLink href={localizePath('/', page.data.locale)} variant="outline"
			>{m.portal_error_back()}</ActionLink
		>
	</div>
</div>
