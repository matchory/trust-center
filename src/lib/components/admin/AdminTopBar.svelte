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

	let letters = $derived(initials(null, staffEmail));

	const THEME_LABEL: Record<string, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

	let current = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	let section = $derived(ADMIN_SECTIONS.find((entry) => isSectionActive(entry.path, current)));

	let record = $derived(page.data.breadcrumb);
</script>

<div class="flex items-center justify-between gap-4 border-b border-line bg-panel px-8 py-3">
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
