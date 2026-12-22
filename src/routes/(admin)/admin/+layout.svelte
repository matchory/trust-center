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

	// `LayoutProps`, not `LayoutServerData`: the root layout's data is merged
	// into this one's, and `branding` comes from there rather than being queried
	// a second time here.
	let { data, children }: LayoutProps = $props();

	// `isSectionActive` takes a locale-free path; COMPILED_LOCALES rather than
	// the enabled subset, because the prefix is structural.
	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);

	// The nav shows only what the route would allow, so no link ever 403s. A
	// group whose every entry is filtered out renders nothing at all — an empty
	// "Integrations" heading would disclose the shape of what an approver is
	// refused.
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
	 * Below `lg` the navigation is a drawer: a native modal `<dialog>`, which
	 * brings focus trapping, Escape and an inert page behind it without code of
	 * our own. Its copy of the nav is rendered only while it is open, so the
	 * page never carries two sets of the nav's test ids or two navigations of
	 * the same name.
	 *
	 * Without JavaScript the dialog cannot open, so the menu control is a link
	 * to `#admin-nav` until the page has hydrated, and the sidebar's own nav —
	 * folded away below `lg` — unfolds as a vertical list when it is the
	 * fragment's target (`target:flex`). A `<details>` disclosure was the other
	 * candidate, and the one this layout once rejected: it cannot be forced open
	 * at `lg` by CSS without `::details-content`, which not every supported
	 * browser has, so it would need a second copy of the nav.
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
		// A modal left open while the window widens past `lg` would keep the
		// page inert behind a drawer that is no longer drawn.
		const wide = window.matchMedia('(width >= 64rem)');
		const close = () => wide.matches && drawer?.close();
		wide.addEventListener('change', close);
		return () => wide.removeEventListener('change', close);
	});

	// Closed on the link's own click, before the router moves focus to the new
	// page: closing after it would hand focus back to the menu button, so the
	// next page would start at the menu rather than at its top as any other
	// navigation does. `afterNavigate` is the fallback for a navigation that
	// did not come from the drawer's links (back, a redirect).
	function closeDrawer() {
		drawer?.close();
	}

	afterNavigate(closeDrawer);
	// What was said was about the page left behind. An action that redirects
	// speaks after its navigation, so its outcome is not lost here.
	afterNavigate(announcer.clear);
</script>

{#snippet navGroups(inDrawer: boolean)}
	{#each groups as group (group.key)}
		{@const labelId = `nav-group-${group.key}${inDrawer ? '-drawer' : ''}`}
		<div class="flex shrink-0 flex-col gap-1">
			<!-- Not a heading element: the Integrations group label and the
			     Integrations page's own <h1> are the same word, and a real
			     <h2> here would give the page two same-named accessible
			     headings — a real collision `admin-integrations.spec.ts`
			     caught via `getByRole('heading', ...)` strict-mode.
			     `aria-labelledby` below is what keeps the group's grouping
			     announced to assistive tech despite not being a heading. -->
			<p id={labelId} class="px-2.5 text-sm font-medium text-ink-muted">
				{group.label()}
			</p>

			<ul class="flex flex-col gap-0.5" aria-labelledby={labelId}>
				{#each group.sections as section (section.path)}
					{@const active = isSectionActive(section.path, current)}
					<li class="flex items-center gap-1">
						<!-- Test ids on the sidebar's copy only: the drawer's exists
						     while it is open, and the ids then still name one element. -->
						<a
							href={localizePath(section.path, data.locale)}
							data-testid={inDrawer ? undefined : `admin-nav-${section.path.split('/').pop()}`}
							aria-current={active ? 'page' : undefined}
							onclick={inDrawer ? closeDrawer : undefined}
							class="flex items-center gap-2.5 rounded-lg px-2.5 py-1 text-base whitespace-nowrap
								{active ? 'bg-accent-surface font-medium text-accent' : 'text-ink hover:bg-panel-muted'}"
						>
							<!-- Decorative: the label beside it is the accessible name, and
							     an icon that repeated it would be announced twice. -->
							<section.icon size={16} aria-hidden="true" class="shrink-0" />
							{section.label()}
						</a>

						<!-- Hidden at zero rather than rendered as "0", which is the
						     shape the audit-sink marker already has: a badge is a call
						     to act, and there is nothing to act on. -->
						{#if section.path === '/admin/requests' && data.openRequests}
							<span
								data-testid={inDrawer ? undefined : 'admin-nav-requests-count'}
								class="rounded-full bg-accent-surface px-2 py-0.5 text-xs text-accent"
							>
								{data.openRequests}
							</span>
						{/if}

						<!-- The audit sink's failure mode is that the compliance
						     record quietly stops leaving the box, and on a deployment
						     with no metrics collector nothing else would say so
						     (spec §9, §10). -->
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
	<!-- Three rows: the org block and the user block are pinned, and only the
	     nav between them scrolls (spec §7.2). This replaces a column that
	     fought for pixels — py-0.5 on the items, gap-3 on the nav — to seat
	     every entry without scrolling. That ceiling is structural at 20 entries
	     with icons and German labels, so the padding is back to a real touch
	     target and the scroll is the design rather than the failure. -->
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
			{#if data.branding.logoUrl}
				<img src={data.branding.logoUrl} alt={data.branding.organizationName} class="h-8 w-auto" />
			{:else}
				<!-- A1's mark. Decorative: the title beside it is the link's name. -->
				<span
					class="grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-ink"
					aria-hidden="true"
				>
					<ShieldCheck size={18} />
				</span>
			{/if}
			<span class="flex min-w-0 flex-col">
				<span class="truncate text-base font-semibold">{m.admin_org_title()}</span>
				<!-- Only when an operator named it: unconfigured, the block read
				     "Trust Center / Trust Center". -->
				{#if data.hasOrganizationName}
					<span class="truncate text-sm text-ink-muted">{data.branding.organizationName}</span>
				{/if}
			</span>
		</a>

		<!-- Folded away below `lg`, where the drawer carries it; without
		     JavaScript the menu link targets it and it unfolds in place. -->
		<nav
			id="admin-nav"
			aria-label={m.nav_admin()}
			class="admin-nav hidden flex-col gap-4 target:flex lg:flex lg:min-h-0
				lg:overflow-y-auto"
		>
			{@render navGroups(false)}
		</nav>

		<!-- `hidden lg:flex`: below `lg` the operator is in the top bar instead
		     (A9), and this block would be a third full-width row between the nav
		     strip and the content. -->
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

<!-- Always in the page, so it is there before there is anything to say. -->
<p class="sr-only" aria-live="polite" data-testid="admin-announcement">{announcer.text}</p>

<!-- Clicking the backdrop lands on the dialog itself, since its content fills
     it edge to edge; that closes it, as the drawer pattern leads one to expect. -->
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
			<!-- `admin-nav` for the painted scrollbar the sidebar's nav has. -->
			<nav aria-label={m.nav_admin()} class="admin-nav flex min-h-0 flex-col gap-4 overflow-y-auto">
				{@render navGroups(true)}
			</nav>
		</div>
	{/if}
</dialog>
