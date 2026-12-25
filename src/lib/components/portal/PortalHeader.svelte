<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import Menu from '@lucide/svelte/icons/menu';
	import X from '@lucide/svelte/icons/x';
	import { onMount, tick } from 'svelte';
	import Drawer from '#lib/components/Drawer.svelte';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import LocaleSwitcher from '#lib/components/portal/LocaleSwitcher.svelte';
	import PortalWordmark from '#lib/components/portal/PortalWordmark.svelte';
	import { hydration } from '#lib/hydration.svelte.ts';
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
		hasGatedDocuments: boolean;
		organizationName: string;
		logoUrl: string | null;
		darkLogoUrl: string | null;
		requesterEmail: string | null;
	} = $props();

	let path = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	const isCurrent = (target: string) =>
		target === '/' ? path === '/' : path === target || path.startsWith(`${target}/`);

	let yourDocumentsCurrent = $derived(path === '/access');

	let inRequestFlow = $derived(path === '/request' || path === '/access/verify');

	let offersRequest = $derived(!requesterEmail && !inRequestFlow && hasGatedDocuments);

	let entries = $derived([
		{ key: 'overview', path: '/' as const, label: m.nav_overview() },
		...presentPortalSections(sections).map((section) => ({
			key: section.key,
			path: section.path,
			label: section.label()
		}))
	]);

	const NAV_LINK =
		'block border-b-2 border-transparent py-1 text-ink-muted hover:text-ink aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-ink';
	const SECTION_LINK = `${NAV_LINK} min-[900px]:pt-1 min-[900px]:pb-3`;
	const DRAWER_LINK =
		'block rounded-[var(--ui-radius)] px-3 py-2.5 text-ink hover:bg-panel-muted aria-[current=page]:bg-accent-surface aria-[current=page]:font-medium aria-[current=page]:text-accent';
	const MENU_BUTTON =
		'-mr-2.5 grid size-11 shrink-0 place-items-center rounded-[var(--ui-radius)] text-ink hover:bg-panel-muted';

	/** Until hydration the menu button links to `#portal-menu`, and `:target` unfolds it. */
	let drawer = $state<Drawer>();
	let drawerOpen = $state(false);
	const closeDrawer = () => drawer?.close();

	onMount(() => {
		// Left by the pre-hydration menu link; a reload would unfold the links again.
		if (page.url.hash === '#portal-menu') {
			void tick().then(() =>
				// eslint-disable-next-line svelte/no-navigation-without-resolve
				replaceState(`${page.url.pathname}${page.url.search}`, page.state)
			);
		}
	});
</script>

{#snippet menuIcon()}<Menu size={20} aria-hidden="true" />{/snippet}

<header class="border-b border-line bg-canvas">
	<div
		class="mx-auto flex max-w-[1120px] flex-wrap items-center gap-x-4 gap-y-3 px-8 py-3 p-small
			min-[900px]:gap-x-7 min-[900px]:gap-y-2 min-[900px]:pt-[18px] min-[900px]:pb-0"
	>
		<a
			href={localizePath('/', locale)}
			class="flex min-w-0 flex-1 items-center gap-3 text-ink min-[900px]:flex-none"
		>
			<PortalWordmark {organizationName} {logoUrl} {darkLogoUrl} />
		</a>

		<!-- `hydration.done` too: `:target` does not follow `replaceState` clearing the hash. -->
		<div
			id="portal-menu"
			class="p-noprint order-last hidden w-full flex-col gap-3
				{hydration.done ? '' : 'max-[899px]:target:flex'}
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

			<div
				class="flex flex-wrap items-center gap-x-4 gap-y-2 min-[900px]:ml-auto min-[900px]:min-h-11"
			>
				<LocaleSwitcher {locales} current={locale} />
				{#if hasGatedDocuments}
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

		<div
			class="p-noprint flex items-center gap-x-4
				{requesterEmail || offersRequest ? '' : 'min-[900px]:hidden'}"
		>
			{#if requesterEmail}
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
				<ActionLink
					href={localizePath('/request', locale)}
					variant="action"
					class="whitespace-nowrap"
					data-testid="header-request-access"
				>
					{m.documents_request_access()}
				</ActionLink>
			{/if}

			{#if hydration.done}
				<button
					type="button"
					data-testid="portal-menu"
					aria-label={m.portal_menu()}
					aria-haspopup="dialog"
					aria-expanded={drawerOpen}
					class="{MENU_BUTTON} min-[900px]:hidden"
					onclick={() => drawer?.show()}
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

<Drawer
	bind:this={drawer}
	bind:open={drawerOpen}
	wide="(width >= 900px)"
	lockScroll
	label={m.portal_menu()}
	data-testid="portal-drawer"
	class="my-0 mr-0 ml-auto w-80"
>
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
				{#if hasGatedDocuments}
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
</Drawer>
