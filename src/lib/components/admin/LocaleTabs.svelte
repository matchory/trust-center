<script lang="ts">
	import { CircleCheck } from '@lucide/svelte';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		locales,
		initial,
		completeness,
		layout = 'tabs',
		children
	}: {
		locales: readonly string[];
		initial: string;
		completeness: (locale: string) => { missing: number; total: number };
		layout?: 'tabs' | 'stacked';
		children: import('svelte').Snippet<[string]>;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once: the chosen tab must survive a form action's invalidation.
	let active = $state(initial);
</script>

{#snippet chip(locale: string, state: { missing: number; total: number })}
	<span lang={locale}>{endonym(locale)}</span>
	{#if state.missing === 0}
		<CircleCheck size={12} class="ml-1 text-ok" aria-hidden="true" />
	{:else if state.missing === state.total}
		<span class="ml-1 text-xs text-ink-muted">{m.admin_locale_empty()}</span>
	{:else}
		<span class="ml-1 text-xs text-warn">
			{m.admin_locale_fields_missing({ count: state.missing })}
		</span>
	{/if}
{/snippet}

<div class="mb-3 flex gap-2 border-b border-line">
	{#each locales as locale (locale)}
		{@const state = completeness(locale)}
		{#if layout === 'stacked'}
			<a
				href="#locale-pane-{locale}"
				data-testid="locale-tab-{locale}"
				class="border-b-2 border-transparent px-3 py-2 text-sm text-ink-muted"
			>
				{@render chip(locale, state)}
			</a>
		{:else}
			<button
				type="button"
				data-testid="locale-tab-{locale}"
				onclick={() => (active = locale)}
				class="border-b-2 px-3 py-2 text-sm {active === locale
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
		class={layout === 'stacked' && state.missing > 0
			? 'rounded-md border border-warn/30 bg-warn-surface p-3'
			: ''}
	>
		{#if layout === 'stacked'}
			<p class="mb-2 text-xs {state.missing > 0 ? 'text-warn' : 'text-ink-muted'}">
				<span lang={locale}>{endonym(locale)}</span> · {state.missing === 0
					? m.admin_locale_complete()
					: m.admin_locale_fields_missing({ count: state.missing })}
			</p>
		{/if}
		{@render children(locale)}
	</div>
{/each}
