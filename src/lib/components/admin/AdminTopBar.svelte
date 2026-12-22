<script lang="ts">
	import { page } from '$app/state';
	import { initials } from '#lib/initials.ts';
	import { ADMIN_SECTIONS, isSectionActive } from '#lib/admin/sections.ts';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import SignOutForm from '#lib/components/admin/SignOutForm.svelte';
	import { Monitor, Moon, Sun } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { parseTheme, THEMES, type Theme } from '#lib/theme.ts';
	import { documentTitle } from '#lib/document-title.ts';

	let {
		organizationName,
		theme,
		staffEmail,
		locale,
		menu
	}: {
		organizationName: string;
		theme: string;
		staffEmail: string;
		locale: string;
		/** The layout's menu control, shown below `lg` where the sidebar is folded away. */
		menu: Snippet;
	} = $props();

	/**
	 * A9 puts the operator in the **top bar** as a circular initials avatar. At
	 * narrow widths the sidebar has reflowed into a nav strip, and the user block
	 * pinned to its foot became a third full-width row between the strip and the
	 * content — a row spent on something that is not navigation.
	 *
	 * Initials from the local part, which is the only name this component has:
	 * `l.reiter@matchory.com` reads `LR`, `admin@…` reads `AD`. The address is the
	 * avatar's accessible name, because two letters identify nobody — and below
	 * `lg` this is the only place it appears, the sidebar's footer being hidden.
	 */
	// The same rule as the sidebar's `Avatar`, so one person never wears two
	// sets of letters depending on the viewport. Not `Avatar` itself: that one
	// is decorative, and this one is the address's only appearance below `lg`.
	let letters = $derived(initials(null, staffEmail));

	const THEME_LABEL: Record<Theme, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

	const THEME_ICON = { light: Sun, dark: Moon, system: Monitor } as const;

	// One button that posts the *next* theme, so cycling needs no script: the
	// form's value is decided when the page is rendered. The order is THEMES'
	// own, light → dark → system and round again.
	let currentTheme = $derived(parseTheme(theme) ?? 'system');
	let nextTheme = $derived(THEMES[(THEMES.indexOf(currentTheme) + 1) % THEMES.length]!);
	let ThemeIcon = $derived(THEME_ICON[currentTheme]);
	let themeLabel = $derived(
		m.admin_theme_cycle({
			current: THEME_LABEL[currentTheme](),
			next: THEME_LABEL[nextTheme]()
		})
	);

	// `isSectionActive` takes a locale-free path; COMPILED_LOCALES rather than
	// the enabled subset, because the prefix is structural.
	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	let section = $derived(ADMIN_SECTIONS.find((entry) => isSectionActive(entry.path, current)));

	// The third segment is the route's to supply, because only the route knows
	// what a record is called — an id in the URL is not a name (spec §7.3).
	// Routes that return nothing get two segments and the <h1> below says the
	// rest.
	// A string is the one-record shorthand; a trail names the parents between
	// the section and the page (an agreement above its version).
	let trail = $derived.by(() => {
		const crumb = page.data.breadcrumb;
		return typeof crumb === 'string' ? [{ label: crumb }] : (crumb ?? []);
	});

	// Every crumb but the current page is a link. The section's crumb is the
	// current page only on the section's own list: under it, on a record or on
	// a sub-screen such as the control groups, it leads back there.
	let sectionCurrent = $derived(trail.length === 0 && section?.path === current);

	// The tab's title is the whole breadcrumb read backwards, so the two can
	// never disagree: the page, any parents between, its section, the
	// organisation.
	let title = $derived(
		documentTitle(
			...trail.map((crumb) => crumb.label).reverse(),
			section?.label(),
			organizationName
		)
	);
</script>

<!-- An error page names itself (`(admin)/admin/+error.svelte`): the breadcrumb
     of an address that failed would title the tab as the page it is not. -->
<svelte:head>
	{#if !page.error}
		<title>{title}</title>
	{/if}
</svelte:head>

<header
	class="flex items-center justify-between gap-4 border-b border-line bg-panel px-4 py-3 lg:px-8"
>
	<div class="flex min-w-0 items-center gap-3">
		{@render menu()}

		<!-- aria-label rather than a heading: the page's own <h1> is the heading,
		     and a breadcrumb that announced itself as one would compete with it.
		     Links are built with `localizePath`, never `resolve()`: a prefixed
		     path is not a route id (hooks.ts's reroute). -->
		<nav aria-label={m.admin_breadcrumb()} data-testid="admin-breadcrumb" class="min-w-0 text-sm">
			<ol class="flex min-w-0 items-center gap-2 text-ink-muted">
				<!-- The organisation is left out on a phone: the row above already
				     names it, and three truncated crumbs read as none. -->
				<li class="hidden truncate sm:list-item">
					{#if current === '/admin'}
						{organizationName}
					{:else}
						<a href={localizePath('/admin', locale)} class="hover:text-ink hover:underline">
							{organizationName}
						</a>
					{/if}
				</li>
				{#if section}
					<li aria-hidden="true" class="hidden sm:list-item">/</li>
					<li
						data-testid="admin-breadcrumb-section"
						aria-current={sectionCurrent ? 'page' : undefined}
						class="truncate {sectionCurrent ? 'text-ink' : ''}"
					>
						{#if sectionCurrent}
							{section.label()}
						{:else}
							<a href={localizePath(section.path, locale)} class="hover:text-ink hover:underline">
								{section.label()}
							</a>
						{/if}
					</li>
				{/if}
				{#each trail as crumb, index (index)}
					<!-- Nothing stands before the first one on a phone where the page has
					     no section: the organisation is left out there. -->
					<li aria-hidden="true" class={index === 0 && !section ? 'hidden sm:list-item' : ''}>/</li>
					{#if index < trail.length - 1}
						<li data-testid="admin-breadcrumb-parent" class="truncate">
							{#if crumb.path}
								<a href={localizePath(crumb.path, locale)} class="hover:text-ink hover:underline">
									{crumb.label}
								</a>
							{:else}
								{crumb.label}
							{/if}
						</li>
					{:else}
						<li data-testid="admin-breadcrumb-record" aria-current="page" class="truncate text-ink">
							{crumb.label}
						</li>
					{/if}
				{/each}
			</ol>
		</nav>
	</div>

	<div class="flex shrink-0 items-center gap-3">
		<form method="POST" action="/admin/theme" class="flex shrink-0">
			<!-- Search too, not just the path: /admin/audit carries its filter in
		     the query string, so returning to the bare path silently cleared
		     the filter an auditor had built. `safeReturnPath` already admits a
		     query and is tested for it. -->
			<input type="hidden" name="returnTo" value={`${page.url.pathname}${page.url.search}`} />
			<!-- The name says the mode in force and what a press does, since the
			     icon alone shows only the first and a toggle's next state is not
			     obvious from three. -->
			<button
				name="theme"
				value={nextTheme}
				data-testid="theme-toggle"
				aria-label={themeLabel}
				title={themeLabel}
				class="grid size-8 place-items-center rounded-lg text-ink-muted hover:bg-panel-muted hover:text-ink"
			>
				<ThemeIcon size={16} aria-hidden="true" />
			</button>
		</form>

		<!-- Below `lg` only: at wide widths the sidebar's own footer carries the
		     address, the role and Sign out, and two of each would be worse than
		     none. The sign-out sits beside the avatar rather than inside a menu,
		     because a menu needs JavaScript and this is the only way out of the
		     console on a narrow screen. -->
		<div class="flex items-center gap-2 lg:hidden">
			<span
				data-testid="staff-avatar"
				role="img"
				aria-label={staffEmail}
				title={staffEmail}
				class="grid size-7 place-items-center rounded-full bg-accent-surface text-xs text-accent"
			>
				{letters}
			</span>
			<SignOutForm testId="sign-out-narrow" />
		</div>
	</div>
</header>
