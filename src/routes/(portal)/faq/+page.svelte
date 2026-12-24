<script lang="ts">
	import { PAGE_HEADER, PAGE_LEAD } from '#lib/components/portal/styles.ts';
	import AnswerGroups from '#lib/components/portal/AnswerGroups.svelte';
	import SearchField from '#lib/components/portal/SearchField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let contactEmail = $derived(data.branding.contactEmail);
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
	<AnswerGroups groups={data.groups} />
{/if}
