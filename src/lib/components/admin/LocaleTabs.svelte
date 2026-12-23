<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import type { TranslationRemoval } from '#lib/admin/translated.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import { endonym, languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	let {
		locales,
		initial,
		refused = null,
		completeness,
		removal = null,
		children
	}: {
		locales: readonly string[];
		initial: string;
		refused?: { locale?: string } | null;
		completeness: (locale: string) => { missing: number; total: number };
		/** Offered on a tab that is not empty. */
		removal?: TranslationRemoval | null;
		children: import('svelte').Snippet<[string]>;
	} = $props();

	// svelte-ignore state_referenced_locally
	// Seeded once: the chosen tab must survive a form action's invalidation.
	let active = $state(opened(refused) ?? initial);

	function opened(refusal: typeof refused): string | undefined {
		return locales.find((locale) => locale === refusal?.locale);
	}

	function removable(locale: string): boolean {
		if (!removal || removal.keep === locale) return false;
		if (removal.stored) return removal.stored(locale);
		const state = completeness(locale);
		return state.missing < state.total;
	}

	$effect(() => {
		const locale = opened(refused);
		if (locale) active = locale;
	});
</script>

<div class="mb-3 flex gap-2 overflow-x-auto border-b border-line">
	{#each locales as locale (locale)}
		{@const state = completeness(locale)}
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
		</button>
	{/each}
</div>

{#each locales as locale (locale)}
	<!-- Every pane stays mounted: one that is not posts no fields, and saving would blank its
	     locale. -->
	<div id="locale-pane-{locale}" hidden={locale !== active} class="locale-pane">
		<!-- Without JavaScript every pane is shown, so each names its language. -->
		<noscript><p class="mt-4 mb-2 font-medium" lang={locale}>{endonym(locale)}</p></noscript>
		{@render children(locale)}
		{#if removable(locale)}
			{@const language = languageName(locale, getLocale())}
			<div class="mt-4">
				<ConfirmAction
					action="?/removeTranslation"
					label={m.admin_translation_remove({ language })}
					sentence={removal!.sentence(language)}
					testId="remove-translation-{locale}"
					size="sm"
					via={{ form: removal!.form, name: 'locale', value: locale }}
				/>
			</div>
		{/if}
	</div>
{/each}
