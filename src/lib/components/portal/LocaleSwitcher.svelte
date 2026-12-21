<script lang="ts">
	import { page } from '$app/state';
	import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
	import { endonym, localizePath, stripLocale } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		locales,
		current,
		testids = true,
		onnavigate
	}: {
		locales: readonly string[];
		current: string;
		/** False for the drawer's copy, so a test id names one element while it is open. */
		testids?: boolean;
		/**
		 * Called on a language link's click, before the navigation: the drawer
		 * closes then, so focus is not handed back to its menu button after the
		 * router has moved it to the new page.
		 */
		onnavigate?: () => void;
	} = $props();

	// The locale-free path, so switching language keeps the visitor on the page
	// they were reading rather than sending them back to the root.
	let basePath = $derived(stripLocale(page.url.pathname, COMPILED_LOCALES).path);

	// The gated subtree's session cookie is scoped to `/{locale}/access`, so a
	// direct link to the other locale's copy arrives without it and signs the
	// requester out. Going via the switch endpoint — which is under the locale
	// being *left*, and so does receive the cookie — re-issues it at the target
	// path first. See src/routes/(portal)/access/switch/+server.ts.
	let gated = $derived(basePath === '/access' || basePath.startsWith('/access/'));

	function href(locale: string): string {
		return gated
			? `${localizePath('/access/switch', current)}?to=${encodeURIComponent(locale)}`
			: // The query too, so a search or a documents filter survives the switch.
				`${localizePath(basePath, locale)}${page.url.search}`;
	}
</script>

<nav aria-label={m.portal_language()} class="flex items-center gap-2">
	{#each locales as locale, index (locale)}
		{#if index > 0}<span aria-hidden="true" class="text-ink-muted">/</span>{/if}
		{#if locale === current}
			<!-- `lang` on each name: "Deutsch" on an English page is German, and a
			     screen reader says it as German only when told (WCAG 3.1.2). -->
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
				lang={locale}
				class="py-1 text-ink-muted hover:text-ink hover:underline hover:underline-offset-4"
			>
				{endonym(locale)}
			</a>
		{/if}
	{/each}
</nav>
