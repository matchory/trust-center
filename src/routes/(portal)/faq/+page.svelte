<script lang="ts">
	import { PAGE_HEADER, PAGE_LEAD } from '#lib/components/portal/styles.ts';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import { onMount } from 'svelte';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import SearchField from '#lib/components/portal/SearchField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let contactEmail = $derived(data.branding.contactEmail);

	// Not every browser opens a <details> that a fragment names.
	onMount(() => {
		function openTarget() {
			// `#%` is not valid percent-encoding and throws.
			let id: string;
			try {
				id = decodeURIComponent(location.hash.slice(1));
			} catch {
				return;
			}
			const target = id.startsWith('question-') ? document.getElementById(id) : null;
			if (target instanceof HTMLDetailsElement) target.open = true;
		}
		openTarget();
		addEventListener('hashchange', openTarget);
		return () => removeEventListener('hashchange', openTarget);
	});
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_nav_faq()}
	description={m.portal_questions_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.portal_nav_faq()}</h1>
	{#if contactEmail}
		<p class={PAGE_LEAD} data-testid="faq-contact">
			{m.portal_questions_contact_before()}
			<a href="mailto:{contactEmail}" class="p-link">{m.portal_questions_contact_link()}</a>.
		</p>
	{/if}
</header>

<div class="mb-10 max-w-[560px]" data-testid="faq-search">
	<SearchField action={localizePath('/search', data.locale)} />
</div>

{#if data.groups.length === 0}
	<p data-testid="faq-empty" class="text-ink-muted">{m.portal_questions_empty()}</p>
{:else}
	{#each data.groups as group (group.slug)}
		<section class="mb-12" data-testid="faq-category-{group.slug}">
			<h2 class="mb-4 flex flex-wrap items-baseline gap-x-3 p-group">
				{group.name}
				{#if group.isFallback}<FallbackNotice locale={group.nameLocale} />{/if}
			</h2>

			<div class="p-card divide-y divide-line overflow-hidden bg-panel">
				{#each group.answers as item (item.id)}
					<details class="group" data-testid="answer-{item.slug}" id="question-{item.slug}">
						<summary
							class="flex cursor-pointer list-none items-start gap-4 px-5 py-4 font-medium marker:hidden hover:bg-accent-surface [&::-webkit-details-marker]:hidden"
						>
							<span class="flex-1">
								{item.question}
								{#if item.isTranslationFallback}
									<FallbackNotice locale={item.translationLocale} />
								{/if}
							</span>
							<ChevronDown
								size={20}
								aria-hidden="true"
								class="mt-0.5 shrink-0 text-ink-muted group-open:rotate-180"
							/>
						</summary>
						<div class="max-w-[62ch] px-5 pt-2 pr-14 pb-5 whitespace-pre-line">{item.answer}</div>
					</details>
				{/each}
			</div>
		</section>
	{/each}
{/if}
