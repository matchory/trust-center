<script lang="ts">
	import { page } from '$app/state';
	import { initials } from '#lib/initials.ts';
	import { ADMIN_SECTIONS, isSectionActive } from '#lib/admin/sections.ts';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import SignOutForm from '#lib/components/admin/SignOutForm.svelte';
	import Monitor from '@lucide/svelte/icons/monitor';
	import Moon from '@lucide/svelte/icons/moon';
	import Sun from '@lucide/svelte/icons/sun';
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
		menu: Snippet;
	} = $props();

	let letters = $derived(initials(null, staffEmail));

	const THEME_LABEL: Record<Theme, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

	const THEME_ICON = { light: Sun, dark: Moon, system: Monitor } as const;

	let currentTheme = $derived(parseTheme(theme) ?? 'system');
	let nextTheme = $derived(THEMES[(THEMES.indexOf(currentTheme) + 1) % THEMES.length]!);
	let ThemeIcon = $derived(THEME_ICON[currentTheme]);
	let themeLabel = $derived(
		m.admin_theme_cycle({
			current: THEME_LABEL[currentTheme](),
			next: THEME_LABEL[nextTheme]()
		})
	);

	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	let section = $derived(ADMIN_SECTIONS.find((entry) => isSectionActive(entry.path, current)));

	let trail = $derived.by(() => {
		const crumb = page.data.breadcrumb;
		return typeof crumb === 'string' ? [{ label: crumb }] : (crumb ?? []);
	});

	let sectionCurrent = $derived(trail.length === 0 && section?.path === current);

	let title = $derived(
		documentTitle(
			...trail.map((crumb) => crumb.label).reverse(),
			section?.label(),
			organizationName
		)
	);
</script>

<!-- An error page sets its own title. -->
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

		<nav aria-label={m.admin_breadcrumb()} data-testid="admin-breadcrumb" class="min-w-0 text-sm">
			<ol class="flex min-w-0 items-center gap-2 text-ink-muted">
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
			<input type="hidden" name="returnTo" value={`${page.url.pathname}${page.url.search}`} />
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
