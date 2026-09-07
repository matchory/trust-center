<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { ADMIN_SECTIONS, isSectionActive, SECTION_GROUPS } from '$lib/admin/sections';
	import { COMPILED_LOCALES } from '$lib/i18n/compiled';
	import { localizePath, stripLocale } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { THEMES } from '$lib/theme';
	import type { LayoutProps } from './$types';

	// `LayoutProps`, not `LayoutServerData`: the root layout's data is merged
	// into this one's, and `branding` comes from there rather than being queried
	// a second time here.
	let { data, children }: LayoutProps = $props();

	const THEME_LABEL: Record<string, () => string> = {
		light: () => m.admin_theme_light(),
		dark: () => m.admin_theme_dark(),
		system: () => m.admin_theme_system()
	};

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
					section.group === group.key && (!section.role || section.role === data.staff.role)
			)
		})).filter((group) => group.sections.length > 0)
	);
</script>

<svelte:head>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="admin-shell min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[15rem_1fr]">
	<!-- Below `lg` this is the same markup reflowed by CSS into a scrolling
	     strip above the content, rather than a disclosure. A <details> cannot be
	     forced open by CSS at wide viewports, so honouring one would mean a
	     second copy of the nav; a JavaScript drawer would either render
	     collapsed on the server, leaving a no-JS operator with no navigation, or
	     render open and visibly collapse on hydration. -->
	<!-- gap-6→gap-4 and py-4→py-3 here, plus lg:gap-5→lg:gap-3 on the <nav>
	     below. These are not cosmetic: before them the nav ran 750px against
	     671px of column at 1440×900, so Zugriffseinstellungen and Audit-Log sat
	     below the fold — reachable only by scrolling, and macOS overlay
	     scrollbars show nothing until a gesture starts, so nothing said more nav
	     existed. On those two pages the active-state highlight was never visible
	     at all.

	     Do not re-simplify this to the item-padding change alone. That was tried
	     and measured 674 against 671 — three pixels short. The margin is thin, so
	     `admin-audit.spec.ts`'s "seats every nav entry" test measures it rather
	     than trusting arithmetic; a twentieth entry will fail there first. -->
	<div
		class="flex flex-col gap-4 border-b border-line bg-panel px-4 py-3
			lg:sticky lg:top-0 lg:h-screen lg:overflow-hidden lg:border-r lg:border-b-0"
	>
		<a href={resolve('/admin')} class="flex items-center gap-2 px-2">
			{#if data.branding.logoStorageKey}
				<img src="/api/branding/logo" alt={data.branding.organizationName} class="h-6 w-auto" />
			{/if}
			<span class="truncate text-sm font-semibold">{data.branding.organizationName}</span>
		</a>

		<nav
			aria-label={m.nav_admin()}
			class="flex gap-6 overflow-x-auto lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-3
				lg:overflow-x-visible lg:overflow-y-auto"
		>
			{#each groups as group (group.key)}
				<div class="flex shrink-0 flex-col gap-1">
					{#if group.label}
						<!-- Not a heading element: the Integrations group label and the
						     Integrations page's own <h1> are the same word, and a real
						     <h2> here would give the page two same-named accessible
						     headings — a real collision `admin-integrations.spec.ts`
						     caught via `getByRole('heading', ...)` strict-mode.
						     `aria-labelledby` below is what keeps the group's grouping
						     announced to assistive tech despite not being a heading. -->
						<p
							id="nav-group-{group.key}"
							class="px-2 text-[11px] font-medium tracking-[0.06em] text-ink-muted uppercase"
						>
							{group.label()}
						</p>
					{/if}

					<ul
						class="flex gap-1 lg:flex-col"
						aria-labelledby={group.label ? `nav-group-${group.key}` : undefined}
					>
						{#each group.sections as section (section.path)}
							{@const active = isSectionActive(section.path, current)}
							<!-- py-0.5, not py-1: across 19 entries that is ~76px, most of what
							     the sidebar needed to seat every group without a scroll. It is
							     not sufficient on its own — see the container comment above — and
							     it is the reason the touch target here is smaller than it looks. -->
							<li class="flex items-center gap-1">
								<a
									href={localizePath(section.path, data.locale)}
									data-testid="admin-nav-{section.path.split('/').pop()}"
									aria-current={active ? 'page' : undefined}
									class="rounded-sm px-2 py-0.5 text-sm whitespace-nowrap
										{active ? 'bg-accent-surface font-medium text-accent' : 'text-ink hover:bg-panel-muted'}"
								>
									{section.label()}
								</a>

								<!-- The audit sink's failure mode is that the compliance
								     record quietly stops leaving the box, and on a deployment
								     with no metrics collector nothing else would say so
								     (spec §9, §10). -->
								{#if section.path === '/admin/settings/integrations' && data.auditSinkBacklog}
									<span
										data-testid="admin-nav-auditsink-backlog"
										title={m.admin_auditsink_backlog()}
										class="rounded-sm bg-warn-surface px-1.5 py-0.5 text-xs text-warn"
									>
										!
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</nav>

		<div class="flex flex-col gap-3 border-t border-line pt-4 text-sm">
			<div class="flex flex-wrap items-center gap-2 px-2">
				<span data-testid="staff-email" class="truncate text-ink-muted">{data.staff.email}</span>
				<span
					data-testid="staff-role"
					class="rounded-sm bg-panel-muted px-1.5 py-0.5 text-xs text-ink-muted"
				>
					{data.staff.role}
				</span>
			</div>

			<form method="POST" action="/admin/theme" class="flex items-center gap-1 px-2">
				<!-- Search too, not just the path: /admin/audit carries its filter in
				     the query string, so returning to the bare path silently cleared
				     the filter an auditor had built. `safeReturnPath` already admits
				     a query and is tested for it. -->
				<input type="hidden" name="returnTo" value={`${page.url.pathname}${page.url.search}`} />
				<span class="sr-only">{m.admin_appearance()}</span>
				{#each THEMES as option (option)}
					<button
						name="theme"
						value={option}
						data-testid="theme-{option}"
						aria-pressed={data.theme === option}
						class="rounded-sm px-2 py-0.5 text-xs text-ink-muted hover:bg-panel-muted
							aria-pressed:bg-accent-surface aria-pressed:text-accent"
					>
						{THEME_LABEL[option]?.() ?? option}
					</button>
				{/each}
			</form>

			<form method="POST" action="/auth/logout" class="px-2">
				<button
					data-testid="sign-out"
					type="submit"
					class="text-sm text-ink-muted underline underline-offset-4 hover:text-ink"
				>
					{m.admin_sign_out()}
				</button>
			</form>
		</div>
	</div>

	<main class="mx-auto w-full max-w-[1200px] px-8 py-8">
		{@render children()}
	</main>
</div>
