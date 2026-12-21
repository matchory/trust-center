<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { documentTitle } from '#lib/document-title.ts';
	import { m } from '#lib/paraglide/messages.js';

	// Rendered inside the portal layout, so the visitor keeps the navigation and
	// the way to ask for access; an absent section answers 404 here (spec §6.1).
	let notFound = $derived(page.status === 404);
	// The search's limiter says so itself; any other 429 shows the generic message.
	let throttled = $derived(page.error?.code === 'search-throttled');
	let title = $derived(
		throttled
			? m.portal_search_throttled_title()
			: notFound
				? m.portal_error_not_found_title()
				: m.portal_error_title()
	);
</script>

<svelte:head>
	<title>{documentTitle(title, page.data.branding?.organizationName)}</title>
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
		<ActionLink href={localizePath('/', page.data.locale)} variant="outline">
			{m.portal_error_back()}
		</ActionLink>
	</div>
</div>
