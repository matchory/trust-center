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
		/**
		 * Which tab opens. Read once, on purpose — see `active` below. Callers pass
		 * their loaded locale and never hold the selection themselves.
		 */
		initial: string;
		/**
		 * The page's `form`: a save refused on one language's text opens that
		 * language, whose pane is where the reason is said. The person may have
		 * saved from another tab, and would see a save that did nothing.
		 */
		refused?: { locale?: string } | null;
		/**
		 * How much of a locale is filled in. Replaces the old `translated`
		 * boolean: A10 distinguishes "empty" from "2 fields missing", and a
		 * boolean cannot say which — a locale one field short looked identical to
		 * one nobody had opened.
		 */
		completeness: (locale: string) => { missing: number; total: number };
		/**
		 * `tabs` shows one pane at a time; `stacked` shows every pane and turns
		 * the chips into status-and-anchor (spec §9.5, as adopted).
		 *
		 * Opt-in, and `tabs` stays the default, because A6 is the only one of this
		 * component's six call sites with a mockup. Making `stacked` universal
		 * would redesign faq, certifications, controls, subprocessors and updates
		 * with no annotation behind it and no assertion to catch the difference.
		 * One component with two behaviours is the deliberate cost.
		 */
		layout?: 'tabs' | 'stacked';
		children: import('svelte').Snippet<[string]>;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once, deliberately not tracking `initial`: the tab a person has
	// clicked must survive a form action's `data` invalidation, which is exactly
	// what this warning describes and exactly what is wanted. Owning the
	// selection here rather than at six call sites means one suppression instead
	// of six, and `pnpm check` stays silent enough to be worth reading.
	let active = $state(opened(refused) ?? initial);

	function opened(refusal: typeof refused): string | undefined {
		return locales.find((locale) => locale === refusal?.locale);
	}

	// Per answer, not per render: each submit replaces `form`, and between two
	// the tab is the person's to choose.
	$effect(() => {
		const locale = opened(refused);
		if (locale) active = locale;
	});
</script>

{#snippet chip(locale: string, state: { missing: number; total: number })}
	<!-- The language's own name, as the invite form and the portal's switcher
	     show it: "de" is a code an operator has to decode. `lang` so a screen
	     reader says "Deutsch" as German (WCAG 3.1.2). -->
	<span lang={locale}>{endonym(locale)}</span>
	<!-- A state in words is a badge, as every other state in the console is: a
	     bare "empty" beside the language read as a stray word. Complete is the
	     glyph alone, the state an operator works towards and needs no reading. -->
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

<!-- A tab never wraps: its label and its state are one line, and the strip
     scrolls sideways instead when the locales outgrow it. -->
<div class="mb-3 flex gap-2 overflow-x-auto border-b border-line">
	{#each locales as locale (locale)}
		{@const state = completeness(locale)}
		{#if layout === 'stacked'}
			<!-- An anchor, not a tab: every pane is on screen, so the chip's job is
			     to say how complete a locale is and to jump to it. `locale-tab-`
			     stays as the id — the element moved, the contract did not (§10). -->
			<a
				href="#locale-pane-{locale}"
				data-testid="locale-tab-{locale}"
				class="inline-flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-ink-muted"
			>
				{@render chip(locale, state)}
			</a>
		{:else}
			<!-- Pressed, not `role="tab"`: that role promises arrow keys between
			     the tabs, and these are ordinary buttons one Tab apart. -->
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
	<!-- Every pane stays mounted under both layouts, and only visibility
	     changes. Rendering just the active one was right while each locale had
	     its own form; with one form spanning every locale, an unmounted pane
	     posts no fields at all and saving would blank the locales nobody had
	     opened. -->
	{@const state = completeness(locale)}
	<!-- A6 tints an incomplete pane and heads it with the locale and its state.
	     Stacked, every pane is on screen at once and they were indistinguishable
	     — so the one an operator has to act on looked exactly like the one they
	     had finished, which is the whole reason A6 stacks them.
	     `warn` rather than `danger`: an untranslated document is not broken, it
	     falls back (`pickTranslation` reports `isFallback` and the portal labels
	     it). Tabs keep their plain pane: there is only ever one on screen, and
	     its chip above already carries the state. -->
	<div
		id="locale-pane-{locale}"
		hidden={layout === 'tabs' && locale !== active}
		class="locale-pane {layout === 'stacked' && state.missing > 0
			? 'rounded-md border border-warn/30 bg-warn-surface p-3'
			: ''}"
	>
		{#if layout === 'tabs'}
			<!-- The tabs need a script. Without one every pane is shown (app.css),
			     so each says which language it is. -->
			<noscript><p class="mt-4 mb-2 font-medium" lang={locale}>{endonym(locale)}</p></noscript>
		{/if}
		{#if layout === 'stacked'}
			<p class="mb-2 text-xs {state.missing > 0 ? 'text-warn' : 'text-ink-muted'}">
				<!-- A colon, not a middle dot: the console uses none in a label. -->
				<span lang={locale}>{endonym(locale)}</span>: {state.missing === 0
					? m.admin_locale_complete()
					: m.admin_locale_fields_missing({ count: state.missing })}
			</p>
		{/if}
		{@render children(locale)}
	</div>
{/each}
