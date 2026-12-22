<script lang="ts">
	import { page } from '$app/state';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import PortalFooter from '#lib/components/portal/PortalFooter.svelte';
	import PortalHeader from '#lib/components/portal/PortalHeader.svelte';
	import PortalWordmark from '#lib/components/portal/PortalWordmark.svelte';
	import StaffBar from '#lib/components/portal/StaffBar.svelte';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { documentTitle } from '#lib/document-title.ts';
	import { consoleRefusal } from '#lib/admin/refusal.ts';
	import { errorKind } from '#lib/error-kind.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PortalShell } from '#lib/portal/shell.ts';

	// What answers an address no route matches (`/en/no-such-page`,
	// `/en/admin/typo`), and any error outside a group with its own page. Only
	// the root layout has run. For an unmatched address it loads what the
	// portal's header is drawn from, so the visitor keeps the navigation and the
	// languages; any other error here has a bare header. There is never console
	// chrome: a signed-out visitor learns nothing about it. The root load
	// normally supplies the locale and branding; it is read defensively all the
	// same, because an error page that throws becomes the bare static fallback.
	type RootData = {
		locale?: string;
		locales?: readonly string[];
		shell?: PortalShell | null;
		branding?: {
			organizationName: string;
			logoUrl: string | null;
			darkLogoUrl: string | null;
			imprintUrl: string | null;
			privacyUrl: string | null;
			securityContactEmail: string | null;
			vulnerabilityPolicyUrl: string | null;
			statusPageUrl: string | null;
		};
		staffEmail?: string | null;
	};
	let data = $derived(page.data as RootData);
	let locale = $derived(
		data.locale ??
			stripLocale(page.url.pathname, COMPILED_LOCALES).locale ??
			COMPILED_LOCALES[0] ??
			'en'
	);
	let organizationName = $derived(data.branding?.organizationName ?? m.site_title());
	let logoUrl = $derived(data.branding?.logoUrl ?? null);
	let darkLogoUrl = $derived(data.branding?.darkLogoUrl ?? null);
	let kind = $derived(errorKind(page.status));
	// A signed-in staff member, from the root load (never in a cached response:
	// see `handle`). They get the bar and a way back to the console; a visitor
	// learns nothing of either.
	let staffEmail = $derived(data.staffEmail ?? null);
	// The console's own failures land here when its layout did not render: a
	// fault in the console layout's load, an address under it no route
	// matches. Signed in, those are worded for staff. (A role `handle` refuses
	// is sent to the console's own error page instead: `refuseRole`.)
	let underConsole = $derived(
		/^\/admin(\/|$)/.test(stripLocale(page.url.pathname, COMPILED_LOCALES).path)
	);
	let inConsole = $derived(staffEmail !== null && underConsole);
	// A sign-in that ended without a session (`/auth/sso/failed`). Where another
	// attempt can succeed that is the first action offered; where only an
	// administrator can help, the page says so instead.
	let signInFailed = $derived(page.error?.code === 'sign-in-failed');
	let canRetry = $derived(signInFailed && page.error?.retry === true);
	// Not under the console's address, signed in or out: the page there is the
	// same neutral one, and the language switch would link into the console.
	let shell = $derived(underConsole ? null : (data.shell ?? null));
	let title = $derived.by(() => {
		if (signInFailed) return m.auth_failed_title();
		if (kind === 'not-found')
			return inConsole ? m.admin_error_not_found_title() : m.portal_error_not_found_title();
		if (kind === 'forbidden')
			return inConsole ? consoleRefusal(page.error).title : m.portal_error_forbidden_title();
		return inConsole ? m.admin_error_fault_title() : m.portal_error_title();
	});
	// Any other 4xx message is one a route chose to say; a 5xx one is
	// SvelteKit's "Internal Error", which says less than the product's own
	// sentence.
	let body = $derived.by(() => {
		// The sign-in failure's message is the product's own, worded per reason.
		if (signInFailed && page.error?.message) return page.error.message;
		if (kind === 'not-found')
			return inConsole ? m.admin_error_not_found_body() : m.portal_error_not_found_body();
		if (kind === 'forbidden')
			return inConsole ? consoleRefusal(page.error).body : m.portal_error_forbidden_body();
		if (kind === 'refused' && page.error?.message) return page.error.message;
		return inConsole ? m.admin_error_fault_body() : m.portal_error_body();
	});
	let reference = $derived(kind === 'fault' ? page.error?.id : undefined);
</script>

<svelte:head>
	<title>{documentTitle(title, organizationName)}</title>
	<meta name="robots" content="noindex" />
	<link rel="stylesheet" href="/branding.css" />
</svelte:head>

<div data-testid="root-error" class="portal-shell flex min-h-screen flex-col bg-canvas text-ink">
	{#if shell}
		<a
			data-testid="skip-to-content"
			href="#content"
			class="p-noprint sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:text-ink focus:shadow"
		>
			{m.portal_skip_to_content()}
		</a>
	{/if}
	{#if staffEmail}
		<StaffBar email={staffEmail} {locale} />
	{/if}
	{#if shell}
		<PortalHeader
			{locale}
			locales={data.locales ?? [locale]}
			sections={shell.sections}
			hasGatedDocuments={shell.hasGatedDocuments}
			{organizationName}
			{logoUrl}
			{darkLogoUrl}
			requesterEmail={null}
		/>
	{:else}
		<header class="border-b border-line bg-canvas">
			<div class="mx-auto flex max-w-[1120px] items-center px-8 py-[18px] p-small">
				<a href={localizePath('/', locale)} class="flex min-w-0 items-center gap-3 text-ink">
					<PortalWordmark {organizationName} {logoUrl} {darkLogoUrl} />
				</a>
			</div>
		</header>
	{/if}

	<main id="content" class="mx-auto w-full max-w-[1120px] flex-1 px-8 py-12">
		<div class="max-w-[62ch] py-8">
			<h1 class="p-title">{title}</h1>
			<p class="mt-4 p-lead text-ink-muted">
				{body}
			</p>
			{#if signInFailed && !canRetry}
				<p data-testid="root-error-ask-admin" class="mt-3 p-lead text-ink-muted">
					{m.auth_failed_ask_admin()}
				</p>
			{/if}
			{#if reference}
				<p data-testid="error-reference" class="mt-3 p-small text-ink-muted wrap-anywhere">
					{m.error_reference({ id: reference })}
				</p>
			{/if}
			<div class="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
				{#if canRetry}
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
				<!-- A console error goes back to the console. Elsewhere staff were
				     browsing the portal, so the overview comes first and the console
				     second, as the bar above also offers it. -->
				<ActionLink
					href={localizePath(inConsole ? '/admin' : '/', locale)}
					variant="outline"
					data-testid="root-error-back"
				>
					{inConsole ? m.error_back_to_console() : m.portal_error_back()}
				</ActionLink>
				{#if staffEmail && !inConsole}
					<ActionLink
						href={localizePath('/admin', locale)}
						variant="text"
						data-testid="root-error-console"
					>
						{m.error_back_to_console()}
					</ActionLink>
				{/if}
			</div>
		</div>
	</main>

	<!-- The footer's imprint and privacy links belong on every public page, an
	     error included. The subscribe link needs to know whether mail is
	     configured, which only the shell says. -->
	{#if data.branding}
		<PortalFooter
			{locale}
			{organizationName}
			{logoUrl}
			{darkLogoUrl}
			imprintUrl={data.branding.imprintUrl}
			privacyUrl={data.branding.privacyUrl}
			securityContactEmail={data.branding.securityContactEmail}
			vulnerabilityPolicyUrl={data.branding.vulnerabilityPolicyUrl}
			statusPageUrl={data.branding.statusPageUrl}
			subscribe={shell !== null && !shell.mailOff && shell.topics.length > 0}
		/>
	{/if}
</div>
