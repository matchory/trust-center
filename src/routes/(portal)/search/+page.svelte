<script lang="ts">
	import AccessPill from '$lib/components/portal/AccessPill.svelte';
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import SearchField from '$lib/components/portal/SearchField.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import StatusPill from '$lib/components/portal/StatusPill.svelte';
	import { formatDay } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { controlStatusLabel, updateKindLabel } from '$lib/portal/words';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const TONE = { implemented: 'ok', in_progress: 'warn', planned: 'neutral' } as const;

	// The order the portal's own navigation uses, so a result group is where the
	// visitor expects the section to be.
	type Kind = PageProps['data']['hits'][number]['kind'];
	const KINDS: { kind: Kind; heading: () => string }[] = [
		{ kind: 'document', heading: () => m.nav_documents() },
		{ kind: 'control', heading: () => m.portal_nav_controls() },
		{ kind: 'answer', heading: () => m.portal_nav_faq() },
		{ kind: 'subprocessor', heading: () => m.nav_subprocessors() },
		{ kind: 'update', heading: () => m.portal_nav_updates() }
	];

	let groups = $derived(
		KINDS.map(({ kind, heading }) => ({
			kind,
			heading: heading(),
			hits: data.hits.filter((hit) => hit.kind === kind)
		})).filter((group) => group.hits.length > 0)
	);
	let showDocumentsLink = $derived(data.sections.includes('documents'));
	let contactEmail = $derived(data.branding.contactEmail);
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_search_title()}
	description={m.portal_search_lead()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<header class="pt-4 pb-8">
	<h1 class="p-title">{m.portal_search_title()}</h1>
	<div class="mt-6 max-w-[560px]" data-testid="search-form">
		<SearchField action={localizePath('/search', data.locale)} value={data.query} />
	</div>
</header>

{#if data.query === ''}
	<p class="max-w-[62ch] text-ink-muted" data-testid="search-intro">{m.portal_search_lead()}</p>
{:else}
	<!-- The summary is the live region: when a client-side navigation swaps the
	     results, the count is what a screen reader hears. -->
	<div aria-live="polite" class="mb-6" data-testid="search-summary">
		{#if data.hits.length === 0}
			<p class="p-group" data-testid="search-empty-message">
				{m.portal_search_empty({ query: data.query })}
			</p>
		{:else if data.truncated}
			<p class="p-small text-ink-muted">
				{m.portal_search_count_more({ count: data.hits.length, query: data.query })}
			</p>
		{:else}
			<p class="p-small text-ink-muted">
				{m.portal_search_count({ count: data.hits.length, query: data.query })}
			</p>
		{/if}
	</div>

	{#if data.hits.length === 0}
		<div data-testid="search-empty">
			<!-- A list only when it has an item: with no documents section and no
			     contact address there is nothing to suggest. -->
			{#if showDocumentsLink || contactEmail}
				<ul role="list" class="grid gap-2">
					{#if showDocumentsLink}
						<li>
							<a
								href={localizePath('/documents', data.locale)}
								class="p-link inline-block leading-6">{m.portal_search_browse_documents()}</a
							>
						</li>
					{/if}
					{#if contactEmail}
						<li>
							<a href="mailto:{contactEmail}" class="p-link inline-block leading-6"
								>{m.portal_search_ask()}</a
							>
						</li>
					{/if}
				</ul>
			{/if}
		</div>
	{:else}
		<div data-testid="search-results">
			{#each groups as group (group.kind)}
				<section class="mb-10" data-testid="search-group-{group.kind}">
					<h2 class="mb-4 p-group">
						{m.portal_search_group({ name: group.heading, count: group.hits.length })}
					</h2>
					<ul role="list" class="p-card divide-y divide-line overflow-hidden bg-panel">
						{#each group.hits as hit (hit.id)}
							<li class="px-5 py-4" data-testid="search-hit-{hit.kind}-{hit.id}">
								<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
									<a
										href={localizePath(hit.href, data.locale)}
										lang={hit.isFallback ? hit.locale : undefined}
										class="p-link font-medium">{hit.title}</a
									>
									{#if hit.tier}<AccessPill tier={hit.tier} where="list" />{/if}
									{#if hit.status}
										<StatusPill tone={TONE[hit.status]}>{controlStatusLabel(hit.status)}</StatusPill
										>
									{/if}
									{#if hit.publishedAt && hit.updateKind}
										<time datetime={hit.publishedAt.toISOString()} class="p-small text-ink-muted"
											>{formatDay(hit.publishedAt, data.locale)}</time
										>
										<StatusPill tone="neutral">{updateKindLabel(hit.updateKind)}</StatusPill>
									{/if}
								</div>
								{#if hit.excerpt}
									<p
										lang={hit.isFallback ? hit.locale : undefined}
										class="mt-1 max-w-[62ch] p-small text-ink-muted"
									>
										{hit.excerpt}
									</p>
								{/if}
								{#if hit.isFallback}<FallbackNotice locale={hit.locale} />{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/each}

			{#if data.truncated}
				<p class="p-small text-ink-muted" data-testid="search-more">
					{m.portal_search_more({ count: data.hits.length })}
				</p>
			{/if}
		</div>
	{/if}
{/if}
