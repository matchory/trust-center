<script lang="ts">
	import { afterNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { Menu, X } from '@lucide/svelte';
	import { onMount, tick } from 'svelte';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import LocaleSwitcher from '#lib/components/portal/LocaleSwitcher.svelte';
	import PortalWordmark from '#lib/components/portal/PortalWordmark.svelte';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { presentPortalSections, type PortalSectionKey } from '#lib/portal/sections.ts';

	let {
		locale,
		locales,
		sections,
		hasGatedDocuments,
		organizationName,
		logoUrl,
		darkLogoUrl,
		requesterEmail
	}: {
		locale: string;
		locales: readonly string[];
		sections: readonly PortalSectionKey[];
		/**
		 * Whether any published document is gated, from the portal layout's load: then
		 * "Your documents" can hold something, and a request can ask for something.
		 */
		hasGatedDocuments: boolean;
		organizationName: string;
		logoUrl: string | null;
		darkLogoUrl: string | null;
		/**
		 * Inside `/access` only, from that subtree's own layout data: the portal's
		 * layout load reads nothing about a visitor, and a public page never has a
		 * requester, because the cookie is scoped to `/{locale}/access`.
		 */
		requesterEmail: string | null;
	} = $props();

	// Locale-free, because reroute strips the prefix and `/de/documents` is not
	// a route id. The overview matches only exactly, or it would be current on
	// every page.
	let path = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	const isCurrent = (target: string) =>
		target === '/' ? path === '/' : path === target || path.startsWith(`${target}/`);

	// "Your documents" is a plain link to `/access`, the same for every visitor:
	// the requester cookie never reaches a public page, so the header cannot
	// know who holds documents, and `/access` sends a stranger to the sign-in
	// form. Only while a gated document is published: public ones need no
	// access, so without a gated one nothing can ever be shared.
	let showYourDocuments = $derived(hasGatedDocuments);
	// Current on the list itself only: the agreement pages under it are steps
	// on the way there.
	let yourDocumentsCurrent = $derived(path === '/access');

	// The request flow is the form and the confirmation link it mails; on
	// either, the button would point the visitor at the step they are on.
	let inRequestFlow = $derived(path === '/request' || path === '/access/verify');

	let offersRequest = $derived(!requesterEmail && !inRequestFlow && hasGatedDocuments);

	let entries = $derived([
		{ key: 'overview', path: '/', label: m.nav_overview() },
		...presentPortalSections(sections).map((section) => ({
			key: section.key,
			path: section.path,
			label: section.label()
		}))
	]);

	const NAV_LINK =
		'block border-b-2 border-transparent py-1 text-ink-muted hover:text-ink aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-ink';
	// From 900px the sections are the header's second row, and the current
	// one's rule sits on the header's bottom edge, as a tab does.
	const SECTION_LINK = `${NAV_LINK} min-[900px]:pt-1 min-[900px]:pb-3`;
	const DRAWER_LINK =
		'block rounded-[var(--ui-radius)] px-3 py-2.5 text-ink hover:bg-panel-muted aria-[current=page]:bg-accent-surface aria-[current=page]:font-medium aria-[current=page]:text-accent';
	// 44px, the portal's control height, so the button lines up with the
	// request button beside it; pulled out by its own inset so the icon, not
	// the hover ground, aligns with the page's right edge.
	const MENU_BUTTON =
		'-mr-2.5 grid size-11 shrink-0 place-items-center rounded-[var(--ui-radius)] text-ink hover:bg-panel-muted';

	/**
	 * Below 900px the navigation is a drawer, as the console's is below `lg`: a
	 * native modal `<dialog>`, which traps focus, closes on Escape and hands focus
	 * back to the menu button without code of our own. Its copy of the links is
	 * rendered only while it is open, so the page never carries two sets of
	 * test ids or two navigations of the same name.
	 *
	 * Without JavaScript the dialog cannot open, so the menu control is a link to
	 * `#portal-menu` until the page has hydrated, and the header's own links,
	 * folded away below 900px, unfold under the header row when they are the
	 * fragment's target.
	 */
	let drawer = $state<HTMLDialogElement>();
	let drawerOpen = $state(false);
	let hydrated = $state(false);

	// The page behind the open drawer does not scroll. Set through the CSSOM:
	// CSP allows no style attribute in markup, and this one exists only while
	// the drawer is open.
	function lockScroll(locked: boolean) {
		if (locked) document.documentElement.style.setProperty('overflow', 'hidden');
		else document.documentElement.style.removeProperty('overflow');
	}

	async function openDrawer() {
		drawerOpen = true;
		await tick();
		drawer?.showModal();
		lockScroll(true);
	}

	onMount(() => {
		hydrated = true;
		// A visitor who pressed the no-script menu link before the page hydrated
		// left `#portal-menu` in the address. The links fold away once hydrated
		// (see the wrapper below); the address is tidied too, so a reload does
		// not reopen them before hydration.
		if (page.url.hash === '#portal-menu') {
			// The page's own address, already locale-prefixed: `resolve()` takes a
			// route id, and `/de/…` is not one (reroute strips the prefix).
			void tick().then(() =>
				// eslint-disable-next-line svelte/no-navigation-without-resolve
				replaceState(`${page.url.pathname}${page.url.search}`, page.state)
			);
		}
		// A modal left open while the window widens past 900px would keep the page
		// inert behind a drawer that is no longer drawn.
		const wide = window.matchMedia('(width >= 900px)');
		const close = () => wide.matches && drawer?.close();
		wide.addEventListener('change', close);
		return () => {
			wide.removeEventListener('change', close);
			// A header torn down with its drawer open never sees the dialog's
			// close event, and would leave the next page unable to scroll.
			lockScroll(false);
		};
	});

	// Closed on the link's own click, before the router moves focus to the new
	// page: closing after it would hand focus back to the menu button, so the
	// next page would start at the menu rather than at its top. `afterNavigate`
	// is the fallback for a navigation that did not come from the drawer's links
	// (back, a redirect, the locale switch).
	function closeDrawer() {
		drawer?.close();
	}

	afterNavigate(closeDrawer);
</script>

{#snippet menuIcon()}<Menu size={20} aria-hidden="true" />{/snippet}

<header class="border-b border-line bg-canvas">
	<!-- Below 900px one row: the name, the main action and the menu button.
	     From 900px two rows, whatever the language: the name with the language,
	     "Your documents" and the main action, then the sections. One row fitted
	     in English and wrapped wherever it ran out in German, which left the
	     action stranded on a line of its own. -->
	<div
		class="mx-auto flex max-w-[1120px] flex-wrap items-center gap-x-4 gap-y-3 px-8 py-3 p-small
			min-[900px]:gap-x-7 min-[900px]:gap-y-2 min-[900px]:pt-[18px] min-[900px]:pb-0"
	>
		<!-- `min-w-0` and `wrap-anywhere` inside: an organisation name is the
		     operator's free text, and one long word must wrap rather than widen
		     the page at 390px. -->
		<a
			href={localizePath('/', locale)}
			class="flex min-w-0 flex-1 items-center gap-3 text-ink min-[900px]:flex-none"
		>
			<PortalWordmark {organizationName} {logoUrl} {darkLogoUrl} />
		</a>

		<!-- Folded away below 900px, where the drawer carries the same links; the
		     no-script menu link targets it, and it unfolds under the row. From
		     900px `contents`, so its children sit in the header row as before.
		     The fragment unfolds it only until hydration: `:target` does not
		     follow `replaceState`, so clearing the hash alone leaves it open. -->
		<div
			id="portal-menu"
			class="p-noprint order-last hidden w-full flex-col gap-3
				{hydrated ? '' : 'max-[899px]:target:flex'}
				min-[900px]:order-none min-[900px]:contents"
		>
			<nav aria-label={m.portal_nav_label()} class="min-[900px]:order-last min-[900px]:w-full">
				<ul
					class="flex flex-col gap-1 min-[900px]:flex-row min-[900px]:flex-wrap min-[900px]:gap-x-[22px]"
				>
					{#each entries as entry (entry.key)}
						<li>
							<a
								href={localizePath(entry.path, locale)}
								data-testid="nav-{entry.key}"
								aria-current={isCurrent(entry.path) ? 'page' : undefined}
								class={SECTION_LINK}
							>
								{entry.label}
							</a>
						</li>
					{/each}
				</ul>
			</nav>

			<!-- As tall as the request button beside it, so the header keeps its
			     height on the pages that do not draw one. -->
			<div
				class="flex flex-wrap items-center gap-x-4 gap-y-2 min-[900px]:ml-auto min-[900px]:min-h-11"
			>
				<LocaleSwitcher {locales} current={locale} />
				{#if showYourDocuments}
					<a
						href={localizePath('/access', locale)}
						data-testid="header-your-documents"
						aria-current={yourDocumentsCurrent ? 'page' : undefined}
						class={NAV_LINK}
					>
						{m.portal_access_title()}
					</a>
				{/if}
			</div>
		</div>

		<!-- From 900px the menu button is gone; with nothing else to hold, the row's
		     gap would push the links beside it off the page's right edge. -->
		<div
			class="p-noprint flex items-center gap-x-4
				{requesterEmail || offersRequest ? '' : 'min-[900px]:hidden'}"
		>
			{#if requesterEmail}
				<!-- Who is signed in, and the way out, where the main button would be:
				     somebody holding documents is past asking for access (P4). A plain
				     POST to an endpoint, so signing out works without script and after
				     the session it ends has already lapsed. Below 900px the address
				     moves into the drawer, so the row stays one line. -->
				<span
					data-testid="access-identity"
					class="min-w-0 break-all text-ink-muted max-[899px]:hidden"
				>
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
			{:else if offersRequest}
				<!-- Not when nothing gated is published: a request would then be filed,
				     confirmed and approved for nothing. -->
				<ActionLink
					href={localizePath('/request', locale)}
					variant="action"
					class="whitespace-nowrap"
					data-testid="header-request-access"
				>
					{m.documents_request_access()}
				</ActionLink>
			{/if}

			{#if hydrated}
				<button
					type="button"
					data-testid="portal-menu"
					aria-label={m.portal_menu()}
					aria-haspopup="dialog"
					aria-expanded={drawerOpen}
					class="{MENU_BUTTON} min-[900px]:hidden"
					onclick={openDrawer}
				>
					{@render menuIcon()}
				</button>
			{:else}
				<a
					href="#portal-menu"
					data-testid="portal-menu"
					aria-label={m.portal_menu()}
					class="{MENU_BUTTON} min-[900px]:hidden"
				>
					{@render menuIcon()}
				</a>
			{/if}
		</div>
	</div>
</header>

<!-- Clicking the backdrop lands on the dialog itself, since its content fills
     it edge to edge; that closes it, as the drawer pattern leads one to expect.
     From the right, the side the menu button is on. -->
<dialog
	bind:this={drawer}
	data-testid="portal-drawer"
	aria-label={m.portal_menu()}
	onclose={() => {
		drawerOpen = false;
		lockScroll(false);
	}}
	onclick={(event) => event.target === drawer && drawer.close()}
	class="my-0 mr-0 ml-auto h-dvh max-h-none w-80 max-w-[85vw] bg-panel text-ink backdrop:bg-canvas/70 backdrop:backdrop-blur-sm"
>
	{#if drawerOpen}
		<div class="flex h-full flex-col gap-4 overflow-y-auto px-5 py-3">
			<div class="flex justify-end">
				<button
					type="button"
					aria-label={m.portal_menu_close()}
					class={MENU_BUTTON}
					onclick={closeDrawer}
				>
					<X size={20} aria-hidden="true" />
				</button>
			</div>
			<nav aria-label={m.portal_nav_label()}>
				<ul class="flex flex-col gap-0.5">
					{#each entries as entry (entry.key)}
						<li>
							<a
								href={localizePath(entry.path, locale)}
								aria-current={isCurrent(entry.path) ? 'page' : undefined}
								onclick={closeDrawer}
								class={DRAWER_LINK}
							>
								{entry.label}
							</a>
						</li>
					{/each}
					{#if showYourDocuments}
						<li class="mt-2 border-t border-line pt-2">
							<a
								href={localizePath('/access', locale)}
								aria-current={yourDocumentsCurrent ? 'page' : undefined}
								onclick={closeDrawer}
								class={DRAWER_LINK}
							>
								{m.portal_access_title()}
							</a>
						</li>
					{/if}
				</ul>
			</nav>
			{#if requesterEmail}
				<p class="px-3 p-small break-all text-ink-muted">
					{m.portal_access_signed_in_as()}
					{requesterEmail}
				</p>
			{/if}
			<div class="mt-auto border-t border-line px-3 pt-4 pb-2">
				<LocaleSwitcher {locales} current={locale} testids={false} onnavigate={closeDrawer} />
			</div>
		</div>
	{/if}
</dialog>
