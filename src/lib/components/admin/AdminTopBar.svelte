<script lang="ts">
	import { page } from '$app/state';
	import { initials } from '#lib/admin/initials.ts';
	import { ADMIN_SECTIONS, isSectionActive } from '#lib/admin/sections.ts';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { stripLocale } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import SignOutForm from '#lib/components/admin/SignOutForm.svelte';
	import { THEMES } from '#lib/theme.ts';

	let {
		organizationName,
		theme,
		staffEmail
	}: { organizationName: string; theme: string; staffEmail: string } = $props();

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

	const THEME_LABEL: Record<string, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

	// `isSectionActive` takes a locale-free path; COMPILED_LOCALES rather than
	// the enabled subset, because the prefix is structural.
	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	let section = $derived(ADMIN_SECTIONS.find((entry) => isSectionActive(entry.path, current)));

	// The third segment is the route's to supply, because only the route knows
	// what a record is called — an id in the URL is not a name (spec §7.3).
	// Routes that return nothing get two segments and the <h1> below says the
	// rest.
	let record = $derived(page.data.breadcrumb);
</script>

<div class="flex items-center justify-between gap-4 border-b border-line bg-panel px-8 py-3">
	<!-- aria-label rather than a heading: the page's own <h1> is the heading,
	     and a breadcrumb that announced itself as one would compete with it. -->
	<nav aria-label={m.admin_breadcrumb()} data-testid="admin-breadcrumb" class="min-w-0 text-sm">
		<ol class="flex min-w-0 items-center gap-2 text-ink-muted">
			<li class="truncate">{organizationName}</li>
			{#if section}
				<li aria-hidden="true">/</li>
				<li class="truncate {record ? '' : 'text-ink'}">{section.label()}</li>
			{/if}
			{#if record}
				<li aria-hidden="true">/</li>
				<li data-testid="admin-breadcrumb-record" class="truncate text-ink">{record}</li>
			{/if}
		</ol>
	</nav>

	<div class="flex shrink-0 items-center gap-3">
		<form method="POST" action="/admin/theme" class="flex shrink-0 items-center gap-1">
			<!-- Search too, not just the path: /admin/audit carries its filter in
		     the query string, so returning to the bare path silently cleared
		     the filter an auditor had built. `safeReturnPath` already admits a
		     query and is tested for it. -->
			<input type="hidden" name="returnTo" value={`${page.url.pathname}${page.url.search}`} />
			<span class="sr-only">{m.admin_appearance()}</span>
			{#each THEMES as option (option)}
				<button
					name="theme"
					value={option}
					data-testid="theme-{option}"
					aria-pressed={theme === option}
					class="rounded-sm px-2 py-0.5 text-sm text-ink-muted hover:bg-panel-muted
					aria-pressed:bg-accent-surface aria-pressed:text-accent"
				>
					{THEME_LABEL[option]?.() ?? option}
				</button>
			{/each}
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
</div>
