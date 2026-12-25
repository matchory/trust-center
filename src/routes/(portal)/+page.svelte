<script lang="ts">
	import Download from '@lucide/svelte/icons/download';
	import { REGISTER_WIDE } from '#lib/components/portal/styles.ts';
	import AccessPill from '#lib/components/portal/AccessPill.svelte';
	import Band from '#lib/components/portal/Band.svelte';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import HomeControls from '#lib/components/portal/HomeControls.svelte';
	import HomeUpdates from '#lib/components/portal/HomeUpdates.svelte';
	import Register from '#lib/components/portal/Register.svelte';
	import SearchField from '#lib/components/portal/SearchField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import StandPanel from '#lib/components/portal/StandPanel.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { documentAction } from '#lib/portal/document-action.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const documentsId = $props.id();

	let title = $derived(
		data.branding.homeTitle[data.locale] ??
			(data.hasOrganizationName
				? m.portal_home_title({ organisation: data.branding.organizationName })
				: m.portal_home_title_we())
	);
	let tabTitle = $derived(data.branding.homeTitle[data.locale] ?? m.nav_overview());
	let lead = $derived(data.branding.homeLead[data.locale] ?? null);
	let hasPanel = $derived(
		data.certifications.length > 0 ||
			data.posture.length > 0 ||
			data.branding.statusPageUrl !== null
	);
	let showDocuments = $derived(data.sections.includes('documents') && data.documents.length > 0);
	let showControls = $derived(data.sections.includes('controls') && data.controlGroups.length > 0);
	let showUpdates = $derived(data.sections.includes('updates') && data.updates.length > 0);

	const WIDE = REGISTER_WIDE;
</script>

<Seo
	baseUrl={data.baseUrl}
	title={tabTitle}
	description={lead ?? m.portal_home_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<div
	class="grid items-start gap-9 pt-4 pb-14{hasPanel
		? ' min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,440px)] min-[900px]:gap-14'
		: ''}"
>
	<div>
		<h1 class="max-w-[22ch] p-title text-balance wrap-anywhere">{title}</h1>
		{#if lead}
			<p class="mt-5 max-w-[46ch] p-lead text-ink-muted wrap-anywhere" data-testid="home-lead">
				{lead}
			</p>
		{/if}
		{#if data.sections.length > 0}
			<div class="mt-8 max-w-[460px]" data-testid="home-search">
				<SearchField action={localizePath('/search', data.locale)} />
			</div>
		{/if}
		{#if data.publicPack}
			<!-- A native POST: `use:enhance` cannot receive a download. -->
			<form
				method="POST"
				action={localizePath('/documents/pack', data.locale)}
				class="p-noprint mt-6"
			>
				<Button type="submit" variant="secondary" data-testid="home-public-pack">
					<Download size={16} aria-hidden="true" />{m.portal_home_public_pack()}
				</Button>
			</form>
		{/if}
		{#if data.publicPack && data.packBusy}
			<p
				role="status"
				class="p-noprint mt-3 max-w-[46ch] p-small"
				data-testid="home-public-pack-busy"
			>
				{m.portal_home_public_pack_busy()}
			</p>
		{/if}
	</div>

	{#if hasPanel}
		<StandPanel
			certifications={data.certifications}
			posture={data.posture}
			statusPageUrl={data.branding.statusPageUrl}
			lastUpdated={data.lastUpdated}
			locale={data.locale}
		/>
	{/if}
</div>

{#if !hasPanel && data.sections.length === 0}
	<EmptyState data-testid="no-sections" message={m.portal_no_sections()} />
{/if}

{#if showDocuments}
	<Band tinted labelledby="{documentsId}-documents" data-testid="home-documents">
		<div class="mb-6 flex flex-wrap items-baseline gap-x-4 gap-y-1">
			<h2 id="{documentsId}-documents" class="p-section">{m.nav_documents()}</h2>
			<a
				href={localizePath('/documents', data.locale)}
				class="p-link ml-auto inline-block leading-6"
			>
				{m.portal_home_documents_all({ count: data.documentCount })}
			</a>
		</div>
		<Register
			caption={m.portal_home_documents_caption()}
			columns={[
				{ key: 'document', label: m.portal_home_col_document() },
				{ key: 'access', label: m.portal_home_col_access(), class: WIDE },
				{ key: 'updated', label: m.portal_home_col_updated(), class: WIDE },
				{ key: 'action', label: m.portal_home_col_action(), hidden: true, class: WIDE }
			]}
		>
			{#each data.documents as item (item.id)}
				{@const offered = documentAction(
					{ id: item.id, tier: item.tier, fileId: item.file?.id ?? null },
					data.locale
				)}
				{#snippet action()}
					{#if offered?.kind === 'download'}
						<a
							href={offered.href}
							aria-label="{m.portal_home_download_pdf()}, {item.title}"
							class="p-link p-print-href"
						>
							{m.portal_home_download_pdf()}
						</a>
					{:else if offered}
						<a
							href={offered.href}
							aria-label="{m.documents_request_access()}, {item.title}"
							class="p-link"
						>
							{m.documents_request_access()}
						</a>
					{/if}
				{/snippet}
				<tr data-testid="home-document-{item.slug}">
					<td>
						<span class="block font-medium">
							{item.title}
							{#if item.isTranslationFallback}
								<FallbackNotice locale={item.translationLocale} />
							{/if}
						</span>
						{#if item.summary}
							<span class="block p-small text-ink-muted">{item.summary}</span>
						{/if}
						{#if item.file && item.isFileFallback}
							<span class="block"><FallbackNotice locale={item.file.locale} /></span>
						{/if}
						<AccessPill tier={item.tier} where="list" class="mt-1.5 min-[900px]:hidden" />
						{#if offered}
							<span class="mt-2 block min-[900px]:hidden" data-testid="narrow-action-{item.slug}">
								{@render action()}
							</span>
						{/if}
					</td>
					<td class={WIDE}><AccessPill tier={item.tier} where="list" /></td>
					<td class="whitespace-nowrap text-ink-muted {WIDE}">
						<time datetime={item.updatedAt.toISOString()}>
							{formatDay(item.updatedAt, data.locale)}
						</time>
					</td>
					<td class="text-right whitespace-nowrap {WIDE}">{@render action()}</td>
				</tr>
			{/each}
		</Register>
	</Band>
{/if}

{#if showControls || showUpdates}
	<!-- `minmax(0,1fr)`: an `auto` column is as wide as its longest word and scrolls a 320px
	     page. -->
	<div
		class="grid grid-cols-[minmax(0,1fr)] gap-14{showDocuments ? ' pt-14' : ''}{showControls &&
		showUpdates
			? ' min-[900px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]'
			: ''}"
	>
		{#if showControls}<HomeControls groups={data.controlGroups} locale={data.locale} />{/if}
		{#if showUpdates}<HomeUpdates
				updates={data.updates}
				locale={data.locale}
				subscribe={!data.mailOff}
			/>{/if}
	</div>
{/if}
