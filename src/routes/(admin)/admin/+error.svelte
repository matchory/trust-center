<script lang="ts">
	import { page } from '$app/state';
	import Button from '#lib/components/ui/Button.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { documentTitle } from '#lib/document-title.ts';
	import { errorKind } from '#lib/error-kind.ts';
	import { m } from '#lib/paraglide/messages.js';

	// Rendered inside the console layout, so the sidebar, the breadcrumb and the
	// drawer stay and every section is one click away. When the layout itself
	// cannot render (a fault in its load), the root error page answers instead,
	// with the staff bar and the same way back; a role `handle` refuses is
	// answered before any page renders, by `src/error.html`.
	let kind = $derived(errorKind(page.status));
	let title = $derived(
		kind === 'not-found'
			? m.admin_error_not_found_title()
			: kind === 'forbidden'
				? m.admin_error_forbidden_title()
				: m.admin_error_fault_title()
	);
	// Any other 4xx says what the route chose to say (the consent page's refusal
	// of a malformed request, for one); a 5xx says the product's own sentence.
	let body = $derived(
		kind === 'not-found'
			? m.admin_error_not_found_body()
			: kind === 'forbidden'
				? m.admin_error_forbidden_body()
				: kind === 'refused' && page.error?.message
					? page.error.message
					: m.admin_error_fault_body()
	);
	let reference = $derived(kind === 'fault' ? page.error?.id : undefined);
</script>

<svelte:head>
	<title>{documentTitle(title, page.data.branding?.organizationName)}</title>
</svelte:head>

<div data-testid="admin-error">
	<PageHeader {title} description={body} />

	{#if reference}
		<p data-testid="error-reference" class="-mt-4 mb-8 text-sm text-ink-muted wrap-anywhere">
			{m.error_reference({ id: reference })}
		</p>
	{/if}

	<Button
		href={localizePath('/admin', page.data.locale)}
		variant="primary"
		data-testid="admin-error-back"
	>
		{m.error_back_to_console()}
	</Button>
</div>
