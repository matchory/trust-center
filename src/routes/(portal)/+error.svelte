<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { documentTitle } from '#lib/document-title.ts';
	import { errorKind } from '#lib/error-kind.ts';
	import { m } from '#lib/paraglide/messages.js';

	// Rendered inside the portal layout, so the visitor keeps the navigation and
	// the way to ask for access; an absent section answers 404 here (spec §6.1).
	// The layout also draws the staff bar above the header for a signed-in
	// staff member.
	let kind = $derived(errorKind(page.status));
	// The search's limiter says so itself; any other 429 shows the generic message.
	let throttled = $derived(page.error?.code === 'search-throttled');
	let deadLink = $derived(page.error?.code === 'subscription-link');
	let staff = $derived(Boolean(page.data.staffEmail));
	let title = $derived(
		throttled
			? m.portal_search_throttled_title()
			: deadLink
				? m.manage_dead_title()
				: kind === 'not-found'
					? m.portal_error_not_found_title()
					: kind === 'forbidden'
						? m.portal_error_forbidden_title()
						: m.portal_error_title()
	);
	let body = $derived(
		throttled
			? m.portal_search_throttled()
			: deadLink
				? m.manage_dead_body()
				: kind === 'not-found'
					? m.portal_error_not_found_body()
					: kind === 'forbidden'
						? m.portal_error_forbidden_body()
						: m.portal_error_body()
	);
	let reference = $derived(kind === 'fault' ? page.error?.id : undefined);
</script>

<svelte:head>
	<title>{documentTitle(title, page.data.branding?.organizationName)}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div data-testid="portal-error" class="max-w-[62ch] py-8">
	<h1 class="p-title">{title}</h1>
	<p class="p-lead mt-4 text-ink-muted" data-testid={throttled ? 'search-throttled' : undefined}>
		{body}
	</p>
	{#if deadLink && !page.data.mailOff && page.data.topics?.length}
		<p class="mt-4">
			<a
				href={localizePath('/subscribe', page.data.locale)}
				data-testid="manage-subscribe-again"
				class="p-link"
			>
				{m.manage_subscribe_again()}
			</a>
		</p>
	{/if}
	{#if reference}
		<p data-testid="error-reference" class="mt-3 p-small text-ink-muted wrap-anywhere">
			{m.error_reference({ id: reference })}
		</p>
	{/if}
	<div class="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
		<!-- Back to the overview for everyone: the visitor was browsing the
		     portal. Staff also get the console, which the bar above offers too. -->
		<ActionLink
			href={localizePath('/', page.data.locale)}
			variant="outline"
			data-testid="portal-error-back"
		>
			{m.portal_error_back()}
		</ActionLink>
		{#if staff}
			<ActionLink
				href={localizePath('/admin', page.data.locale)}
				variant="text"
				data-testid="portal-error-console"
			>
				{m.error_back_to_console()}
			</ActionLink>
		{/if}
	</div>
</div>
