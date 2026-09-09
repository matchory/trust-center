<script lang="ts">
	import { CircleCheck } from '@lucide/svelte';
	import { m } from '$lib/paraglide/messages.js';

	let {
		locales,
		initial,
		completeness,
		children
	}: {
		locales: readonly string[];
		/**
		 * Which tab opens. Read once, on purpose — see `active` below. Callers pass
		 * their loaded locale and never hold the selection themselves.
		 */
		initial: string;
		/**
		 * How much of a locale is filled in. Replaces the old `translated`
		 * boolean: A10 distinguishes "empty" from "2 fields missing", and a
		 * boolean cannot say which — a locale one field short looked identical to
		 * one nobody had opened.
		 */
		completeness: (locale: string) => { missing: number; total: number };
		children: import('svelte').Snippet<[string]>;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once, deliberately not tracking `initial`: the tab a person has
	// clicked must survive a form action's `data` invalidation, which is exactly
	// what this warning describes and exactly what is wanted. Owning the
	// selection here rather than at six call sites means one suppression instead
	// of six, and `pnpm check` stays silent enough to be worth reading.
	let active = $state(initial);
</script>

<div class="mb-3 flex gap-2 border-b border-line">
	{#each locales as locale (locale)}
		{@const state = completeness(locale)}
		<button
			type="button"
			data-testid="locale-tab-{locale}"
			onclick={() => (active = locale)}
			class="border-b-2 px-3 py-2 text-sm {active === locale
				? 'border-ink font-medium'
				: 'border-transparent text-ink-muted'}"
		>
			{locale}
			{#if state.missing === 0}
				<CircleCheck size={12} class="ml-1 text-ok" aria-hidden="true" />
			{:else if state.missing === state.total}
				<span class="ml-1 text-xs text-ink-muted">{m.admin_locale_empty()}</span>
			{:else}
				<span class="ml-1 text-xs text-warn">
					{m.admin_locale_fields_missing({ count: state.missing })}
				</span>
			{/if}
		</button>
	{/each}
</div>

{#each locales as locale (locale)}
	<!-- Every pane stays mounted, and only visibility changes. Rendering just
	     the active one was right while each locale had its own form; with one
	     form spanning every locale, an unmounted pane posts no fields at all and
	     saving would blank the locales nobody had opened. -->
	<div hidden={locale !== active}>{@render children(locale)}</div>
{/each}
