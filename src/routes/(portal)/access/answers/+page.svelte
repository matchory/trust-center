<script lang="ts">
	import AnswerGroups from '#lib/components/portal/AnswerGroups.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { PAGE_HEADER, PAGE_LEAD } from '#lib/components/portal/styles.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_access_answers_title()}
	description={m.portal_access_answers_title()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.portal_access_answers_title()}</h1>
	<p class={PAGE_LEAD}>{m.portal_access_answers_lead()}</p>
</header>

<AnswerGroups groups={data.groups} />

<p>
	<a href={localizePath('/access', data.locale)} class="p-link">{m.portal_agreement_back()}</a>
</p>
