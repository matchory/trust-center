<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { fileValidity, formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { presentPortalSections } from '$lib/portal/sections';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let sections = $derived(presentPortalSections(data.sections));
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.site_title()}
	description={m.portal_tagline()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<PageHeader size="lg" title={m.site_title()} description={m.portal_tagline()} />

{#if data.certifications.length > 0}
	<section class="mb-12" data-testid="certifications">
		<h2 class="mb-4 text-xl font-medium">{m.nav_certifications()}</h2>
		<ul class="grid gap-4 sm:grid-cols-2">
			{#each data.certifications as item (item.id)}
				{@const validity = fileValidity({ validFrom: item.validFrom, validUntil: item.validUntil })}
				<li data-testid="certification-{item.slug}">
					<Panel>
						<div class="flex flex-wrap items-baseline gap-2">
							<span class="font-medium">{item.framework}</span>
							<Badge
								tone={validity === 'expired' ? 'danger' : validity === 'expiring' ? 'warn' : 'ok'}
							>
								{validity === 'expired'
									? m.documents_status_expired()
									: validity === 'expiring'
										? m.documents_status_expiring()
										: m.documents_status_current()}
							</Badge>
							{#if item.isScopeFallback}<FallbackNotice locale={item.scopeLocale} />{/if}
						</div>

						<p class="mt-1 text-base text-ink-muted">{item.scope}</p>
						<p class="mt-1 text-base text-ink-muted">
							{m.certifications_issued_by({ issuer: item.issuer })}
						</p>

						{#if item.validFrom && item.validUntil}
							<p class="text-base text-ink-muted">
								{m.certifications_valid({
									from: formatDate(item.validFrom, data.locale),
									until: formatDate(item.validUntil, data.locale)
								})}
							</p>
						{/if}

						{#if item.certificateFileId}
							<a
								data-testid="certificate-{item.slug}"
								href="/api/documents/{item.certificateFileId}"
								class="mt-2 inline-block text-base text-accent underline underline-offset-4"
							>
								{m.certifications_certificate()}
							</a>
						{/if}
					</Panel>
				</li>
			{/each}
		</ul>
	</section>
{/if}

{#if sections.length === 0}
	<EmptyState data-testid="no-sections" message={m.portal_no_sections()} />
{:else}
	<!-- A whole card is the link, so `Panel` cannot be it: it renders a
	     <section>, and a <section> wrapping an <a> is not a clickable card while
	     an <a> wrapping a <section> is invalid. The token classes here are the
	     one surface in the portal a primitive does not cover. -->
	<ul class="grid gap-4 sm:grid-cols-2">
		{#each sections as section (section.path)}
			<li>
				<a
					href={localizePath(section.path, data.locale)}
					class="block rounded-md border border-line bg-panel p-5 hover:border-line-strong"
				>
					<span class="font-medium">{section.label()}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}
