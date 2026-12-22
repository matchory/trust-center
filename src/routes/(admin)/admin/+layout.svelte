<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, tick } from 'svelte';
	import { announcer } from '#lib/admin/announcer.svelte.ts';
	import {
		ADMIN_SECTIONS,
		isSectionActive,
		SECTION_GROUPS,
		sectionShownTo
	} from '#lib/admin/sections.ts';
	import AdminTopBar from '#lib/components/admin/AdminTopBar.svelte';
	import SignOutForm from '#lib/components/admin/SignOutForm.svelte';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import { Menu, ShieldCheck, X } from '@lucide/svelte';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { staffRoleLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);

	let groups = $derived(
		SECTION_GROUPS.map((group) => ({
			...group,
			sections: ADMIN_SECTIONS.filter(
				(section) =>
					section.group === group.key &&
					sectionShownTo(section, data.staff.role) &&
					(!section.requiresAgents || data.agentsEnabled)
			)
		})).filter((group) => group.sections.length > 0)
	);

	/**
	 * Without JavaScript the menu control links to `#admin-nav`, unfolded as the `:target`. The
	 * drawer's copy exists only while open, so no id is there twice.
	 */
	let drawer = $state<HTMLDialogElement>();
	let drawerOpen = $state(false);
	let hydrated = $state(false);

	async function openDrawer() {
		drawerOpen = true;
		await tick();
		drawer?.showModal();
	}

	onMount(() => {
		hydrated = true;
		// An open modal keeps the page inert even when the drawer is hidden past `lg`.
		const wide = window.matchMedia('(width >= 64rem)');
		const close = () => wide.matches && drawer?.close();
		wide.addEventListener('change', close);
		return () => wide.removeEventListener('change', close);
	});

	// On the link's click, before the router moves focus: closing later returns focus to the menu
	// button.
	function closeDrawer() {
		drawer?.close();
	}

	afterNavigate(closeDrawer);
	// A redirecting action announces after its navigation, so this does not clear its outcome.
	afterNavigate(announcer.clear);
</script>

{#snippet navGroups(inDrawer: boolean)}
	{#each groups as group (group.key)}
		{@const labelId = `nav-group-${group.key}${inDrawer ? '-drawer' : ''}`}
		<div class="flex shrink-0 flex-col gap-1">
			<p id={labelId} class="px-2.5 text-sm font-medium text-ink-muted">
				{group.label()}
			</p>

			<ul class="flex flex-col gap-0.5" aria-labelledby={labelId}>
				{#each group.sections as section (section.path)}
					{@const active = isSectionActive(section.path, current)}
					<li class="flex items-center gap-1">
						<a
							href={localizePath(section.path, data.locale)}
							data-testid={inDrawer ? undefined : `admin-nav-${section.path.split('/').pop()}`}
							aria-current={active ? 'page' : undefined}
							onclick={inDrawer ? closeDrawer : undefined}
							class="flex items-center gap-2.5 rounded-lg px-2.5 py-1 text-base whitespace-nowrap
								{active ? 'bg-accent-surface font-medium text-accent' : 'text-ink hover:bg-panel-muted'}"
						>
							<section.icon size={16} aria-hidden="true" class="shrink-0" />
							{section.label()}
						</a>

						{#if section.path === '/admin/requests' && data.openRequests}
							<span
								data-testid={inDrawer ? undefined : 'admin-nav-requests-count'}
								class="rounded-full bg-accent-surface px-2 py-0.5 text-xs text-accent"
							>
								{data.openRequests}
							</span>
						{/if}

						{#if section.path === '/admin/settings/integrations' && data.auditSinkBacklog}
							<span
								data-testid={inDrawer ? undefined : 'admin-nav-auditsink-backlog'}
								title={m.admin_auditsink_backlog()}
								class="rounded-full bg-warn-surface px-2 py-0.5 text-sm text-warn"
							>
								!
							</span>
						{/if}
					</li>
				{/each}
			</ul>
		</div>
	{/each}
{/snippet}

{#snippet menu()}
	{@const menuClass =
		'grid size-8 shrink-0 place-items-center rounded-lg text-ink hover:bg-panel-muted lg:hidden'}
	{#if hydrated}
		<button
			type="button"
			data-testid="admin-menu"
			aria-label={m.admin_menu()}
			aria-haspopup="dialog"
			aria-expanded={drawerOpen}
			class={menuClass}
			onclick={openDrawer}
		>
			<Menu size={18} aria-hidden="true" />
		</button>
	{:else}
		<a href="#admin-nav" data-testid="admin-menu" aria-label={m.admin_menu()} class={menuClass}>
			<Menu size={18} aria-hidden="true" />
		</a>
	{/if}
{/snippet}

<svelte:head>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="admin-shell min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[15rem_1fr]">
	<aside
		class="flex flex-col gap-4 border-b border-line bg-panel px-4 py-3
			lg:sticky lg:top-0 lg:grid lg:h-screen lg:grid-rows-[auto_1fr_auto] lg:gap-3
			lg:overflow-hidden lg:border-r lg:border-b-0"
	>
		<a
			href={localizePath('/admin', data.locale)}
			data-testid="admin-org"
			class="flex items-center gap-3 px-2"
		>
			{#if data.branding.hasLogo}
				<img src="/api/branding/logo" alt={data.branding.organizationName} class="h-8 w-auto" />
			{:else}
				<span
					class="grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-ink"
					aria-hidden="true"
				>
					<ShieldCheck size={18} />
				</span>
			{/if}
			<span class="flex min-w-0 flex-col">
				<span class="truncate text-base font-semibold">{m.admin_org_title()}</span>
				{#if data.hasOrganizationName}
					<span class="truncate text-sm text-ink-muted">{data.branding.organizationName}</span>
				{/if}
			</span>
		</a>

		<nav
			id="admin-nav"
			aria-label={m.nav_admin()}
			class="admin-nav hidden flex-col gap-4 target:flex lg:flex lg:min-h-0
				lg:overflow-y-auto"
		>
			{@render navGroups(false)}
		</nav>

		<div class="hidden flex-col gap-3 border-t border-line pt-4 text-sm lg:flex">
			<div class="flex items-center gap-3 px-2">
				<Avatar email={data.staff.email} />
				<span class="grid min-w-0">
					<span data-testid="staff-email" class="truncate text-ink">{data.staff.email}</span>
					<span data-testid="staff-role" class="text-sm text-ink-muted">
						{staffRoleLabel(data.staff.role)}
					</span>
				</span>
			</div>

			<SignOutForm testId="sign-out" class="px-2" />
		</div>
	</aside>

	<div class="flex min-w-0 flex-col">
		<AdminTopBar
			organizationName={data.branding.organizationName}
			theme={data.theme}
			staffEmail={data.staff.email}
			locale={data.locale}
			{menu}
		/>

		<main class="mx-auto w-full max-w-[1200px] px-8 py-8">
			{@render children()}
		</main>
	</div>
</div>

<!-- Always rendered: a live region inserted together with its text is not announced. -->
<p class="sr-only" aria-live="polite" data-testid="admin-announcement">{announcer.text}</p>

<!-- A click on the backdrop has the dialog itself as its target. -->
<dialog
	bind:this={drawer}
	data-testid="admin-drawer"
	aria-label={m.admin_menu()}
	onclose={() => (drawerOpen = false)}
	onclick={(event) => event.target === drawer && drawer.close()}
	class="admin-shell m-0 h-dvh max-h-none w-72 max-w-[85vw] bg-panel text-ink backdrop:bg-canvas/70 backdrop:backdrop-blur-sm"
>
	{#if drawerOpen}
		<div class="flex h-full flex-col gap-4 px-4 py-3">
			<div class="flex items-center justify-between gap-2 px-2">
				<span class="truncate text-base font-semibold">{m.admin_org_title()}</span>
				<button
					type="button"
					aria-label={m.admin_menu_close()}
					class="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-panel-muted"
					onclick={() => drawer?.close()}
				>
					<X size={18} aria-hidden="true" />
				</button>
			</div>
			<nav aria-label={m.nav_admin()} class="admin-nav flex min-h-0 flex-col gap-4 overflow-y-auto">
				{@render navGroups(true)}
			</nav>
		</div>
	{/if}
</dialog>
