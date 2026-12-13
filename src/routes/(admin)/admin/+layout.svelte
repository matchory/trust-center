<script lang="ts">
	import { page } from '$app/state';
	import {
		ADMIN_SECTIONS,
		isSectionActive,
		SECTION_GROUPS,
		sectionShownTo
	} from '#lib/admin/sections.ts';
	import AdminTopBar from '#lib/components/admin/AdminTopBar.svelte';
	import SignOutForm from '#lib/components/admin/SignOutForm.svelte';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import { ShieldCheck } from '@lucide/svelte';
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
	<!-- Three rows: the org block and the user block are pinned, and only the
	     nav between them scrolls (spec §7.2). This replaces a column that
	     fought for pixels — py-0.5 on the items, gap-3 on the nav — to seat
	     every entry without scrolling. That ceiling is structural at 20 entries
	     with icons and German labels, so the padding is back to a real touch
	     target and the scroll is the design rather than the failure. -->
	<div
		class="flex flex-col gap-4 border-b border-line bg-panel px-4 py-3
			lg:sticky lg:top-0 lg:grid lg:h-screen lg:grid-rows-[auto_1fr_auto] lg:gap-3
			lg:overflow-hidden lg:border-r lg:border-b-0"
	>
		<a
			href={localizePath('/admin', data.locale)}
			data-testid="admin-org"
			class="flex items-center gap-3 px-2"
		>
			{#if data.branding.logoStorageKey}
				<img src="/api/branding/logo" alt={data.branding.organizationName} class="h-8 w-auto" />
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

		<nav
			aria-label={m.nav_admin()}
			class="admin-nav flex gap-6 overflow-x-auto lg:min-h-0 lg:flex-col lg:gap-4
				lg:overflow-x-visible lg:overflow-y-auto"
		>
			{#each groups as group (group.key)}
				<div class="flex shrink-0 flex-col gap-1">
					<!-- Not a heading element: the Integrations group label and the
					     Integrations page's own <h1> are the same word, and a real
					     <h2> here would give the page two same-named accessible
					     headings — a real collision `admin-integrations.spec.ts`
					     caught via `getByRole('heading', ...)` strict-mode.
					     `aria-labelledby` below is what keeps the group's grouping
					     announced to assistive tech despite not being a heading. -->
					<p id="nav-group-{group.key}" class="px-2.5 text-sm font-medium text-ink-muted">
						{group.label()}
					</p>

					<ul class="flex gap-0.5 lg:flex-col" aria-labelledby="nav-group-{group.key}">
						{#each group.sections as section (section.path)}
							{@const active = isSectionActive(section.path, current)}
							<li class="flex items-center gap-1">
								<a
									href={localizePath(section.path, data.locale)}
									data-testid="admin-nav-{section.path.split('/').pop()}"
									aria-current={active ? 'page' : undefined}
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
										data-testid="admin-nav-requests-count"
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
										data-testid="admin-nav-auditsink-backlog"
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
	</div>

	<div class="flex min-w-0 flex-col">
		<AdminTopBar
			organizationName={data.branding.organizationName}
			theme={data.theme}
			staffEmail={data.staff.email}
		/>

		<main class="mx-auto w-full max-w-[1200px] px-8 py-8">
			{@render children()}
		</main>
	</div>
</div>
