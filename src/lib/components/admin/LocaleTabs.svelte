<script lang="ts">
	import { CircleAlert, CircleCheck } from '@lucide/svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		locales,
		initial,
		refused = null,
		completeness,
		layout = 'tabs',
		children
	}: {
		locales: readonly string[];
		initial: string;
		refused?: { locale?: string } | null;
		completeness: (locale: string) => { missing: number; total: number };
		layout?: 'tabs' | 'stacked';
		children: import('svelte').Snippet<[string]>;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once: the chosen tab must survive a form action's invalidation.
	let active = $state(opened(refused) ?? initial);

	function opened(refusal: typeof refused): string | undefined {
		return locales.find((locale) => locale === refusal?.locale);
	}

	$effect(() => {
		const locale = opened(refused);
		if (locale) active = locale;
	});
</script>

{#snippet chip(locale: string, state: { missing: number; total: number })}
	<span lang={locale}>{endonym(locale)}</span>
	{#if state.missing === 0}
		<CircleCheck size={14} class="shrink-0 text-ok" aria-hidden="true" />
		<span class="sr-only">{m.admin_locale_complete()}</span>
	{:else if state.missing === state.total}
		<Badge>{m.admin_locale_empty()}</Badge>
	{:else}
		<Badge tone="warn" icon={CircleAlert}>
			{m.admin_locale_fields_missing({ count: state.missing })}
		</Badge>
	{/if}
{/snippet}

<div class="mb-3 flex gap-2 overflow-x-auto border-b border-line">
	{#each locales as locale (locale)}
		{@const state = completeness(locale)}
		{#if layout === 'stacked'}
			<a
				href="#locale-pane-{locale}"
				data-testid="locale-tab-{locale}"
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-ink-muted"
			>
				{@render chip(locale, state)}
			</a>
		{:else}
			<!-- Not `role="tab"`, which promises arrow keys between the tabs. -->
			<button
				type="button"
				data-testid="locale-tab-{locale}"
				aria-pressed={active === locale}
				onclick={() => (active = locale)}
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm whitespace-nowrap {active ===
				locale
					? 'border-ink font-medium'
					: 'border-transparent text-ink-muted'}"
			>
				{@render chip(locale, state)}
			</button>
		{/if}
	{/each}
</div>

{#each locales as locale (locale)}
	<!-- Every pane stays mounted: one that is not posts no fields, and saving would blank its
	     locale. -->
	{@const state = completeness(locale)}
	<div
		id="locale-pane-{locale}"
		hidden={layout === 'tabs' && locale !== active}
		class="locale-pane {layout === 'stacked' && state.missing > 0
			? 'rounded-md border border-warn/30 bg-warn-surface p-3'
			: ''}"
	>
		{#if layout === 'tabs'}
			<!-- Without JavaScript every pane is shown, so each names its language. -->
			<noscript><p class="mt-4 mb-2 font-medium" lang={locale}>{endonym(locale)}</p></noscript>
		{/if}
		{#if layout === 'stacked'}
			<p class="mb-2 text-xs {state.missing > 0 ? 'text-warn' : 'text-ink-muted'}">
				<span lang={locale}>{endonym(locale)}</span>: {state.missing === 0
					? m.admin_locale_complete()
					: m.admin_locale_fields_missing({ count: state.missing })}
			</p>
		{/if}
		{@render children(locale)}
	</div>
{/each}
