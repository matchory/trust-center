<script lang="ts">
	import { page } from '$app/state';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { localizeAnyPath, stripLocale } from '#lib/i18n/locale.ts';
	import { documentTitle } from '#lib/document-title.ts';

	let {
		baseUrl,
		title,
		description,
		siteName,
		locale,
		locales,
		defaultLocale,
		noindex = false
	}: {
		baseUrl: string;
		title: string;
		description: string;
		siteName: string;
		locale: string;
		locales: readonly string[];
		defaultLocale: string;
		noindex?: boolean;
	} = $props();

	// The configured origin: behind a TLS proxy `page.url.origin` has the wrong scheme.
	let basePath = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);
	let canonical = $derived(`${baseUrl}${localizeAnyPath(basePath, locale)}`);
</script>

<svelte:head>
	<title>{documentTitle(title, siteName)}</title>
	<meta name="description" content={description} />

	{#if noindex}
		<meta name="robots" content="noindex, nofollow" />
	{:else}
		<link rel="canonical" href={canonical} />
	{/if}

	{#each noindex ? [] : locales as alternate (alternate)}
		<link
			rel="alternate"
			hreflang={alternate}
			href="{baseUrl}{localizeAnyPath(basePath, alternate)}"
		/>
	{/each}
	{#if !noindex}
		<link
			rel="alternate"
			hreflang="x-default"
			href="{baseUrl}{localizeAnyPath(basePath, defaultLocale)}"
		/>
	{/if}

	<meta property="og:type" content="website" />
	<meta property="og:site_name" content={siteName} />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={description} />
	<meta property="og:url" content={canonical} />
	<meta property="og:locale" content={locale} />
	{#each locales.filter((item) => item !== locale) as alternate (alternate)}
		<meta property="og:locale:alternate" content={alternate} />
	{/each}
	<meta name="twitter:card" content="summary" />
</svelte:head>
