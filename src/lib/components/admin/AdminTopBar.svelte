<script lang="ts">
	import { page } from '$app/state';
	import { ADMIN_SECTIONS, isSectionActive } from '$lib/admin/sections';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { THEMES } from '$lib/theme';

	let { organizationName, theme }: { organizationName: string; theme: string } = $props();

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
	let record = $derived(page.data.breadcrumb as string | undefined);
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
</div>
