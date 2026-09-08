<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_faq()}
	description={m.faq_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<PageHeader size="lg" title={m.nav_faq()} description={m.faq_intro()} />

{#if data.groups.length === 0}
	<EmptyState data-testid="faq-empty" message={m.faq_empty()} />
{:else}
	{#each data.groups as group (group.category)}
		<section class="mb-10" data-testid="faq-category-{group.category}">
			<h2 class="mb-3 text-2xl font-medium">{group.category}</h2>

			<Panel flush>
				<dl class="divide-y divide-line">
					{#each group.answers as item (item.id)}
						<div class="p-4" data-testid="answer-{item.slug}" id={item.slug}>
							<dt class="font-medium">
								{item.question}
								{#if item.isTranslationFallback}
									<FallbackNotice locale={item.translationLocale} />
								{/if}
							</dt>
							<!-- Plain text, never markdown: the FAQ is the surface most likely
							     to be pasted into from a questionnaire, and rendering markup
							     would mean shipping a sanitiser or an XSS hole. -->
							<dd class="mt-1 whitespace-pre-line text-ink-muted">{item.answer}</dd>
						</div>
					{/each}
				</dl>
			</Panel>
		</section>
	{/each}
{/if}
