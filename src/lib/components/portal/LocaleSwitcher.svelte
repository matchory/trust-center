<script lang="ts">
	import { page } from '$app/state';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { endonym, localizeAnyPath, localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		locales,
		current,
		testids = true,
		onnavigate
	}: {
		locales: readonly string[];
		current: string;
		testids?: boolean;
		onnavigate?: () => void;
	} = $props();

	let basePath = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);

	// Through the switch endpoint: the session cookie is scoped to the locale being left.
	let gated = $derived(basePath === '/access' || basePath.startsWith('/access/'));

	function href(locale: string): string {
		return gated
			? `${localizePath('/access/switch', current)}?to=${encodeURIComponent(locale)}`
			: `${localizeAnyPath(basePath, locale)}${page.url.search}`;
	}
</script>

<nav aria-label={m.portal_language()} class="flex items-center gap-2">
	{#each locales as locale, index (locale)}
		{#if index > 0}<span aria-hidden="true" class="text-ink-muted">/</span>{/if}
		{#if locale === current}
			<span
				data-testid={testids ? `locale-switch-${locale}` : undefined}
				lang={locale}
				aria-current="true"
				class="font-medium text-ink"
			>
				{endonym(locale)}
			</span>
		{:else}
			<a
				data-testid={testids ? `locale-switch-${locale}` : undefined}
				href={href(locale)}
				onclick={onnavigate}
				hreflang={locale}
				data-sveltekit-reload
				lang={locale}
				class="py-1 text-ink-muted hover:text-ink hover:underline hover:underline-offset-4"
			>
				{endonym(locale)}
			</a>
		{/if}
	{/each}
</nav>
