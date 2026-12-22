<script lang="ts">
	import { ChevronDown } from '@lucide/svelte';
	import FieldError from '#lib/components/portal/FieldError.svelte';
	import { enhance } from '$app/forms';
	import { afterNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import ChoiceCard from '#lib/components/portal/ChoiceCard.svelte';
	import PortalField from '#lib/components/portal/PortalField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { PAGE_HEADER, PAGE_LEAD, PORTAL_INPUT_CLASS } from '#lib/components/portal/styles.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { updateKindDescription, updateKindTopic } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();

	// Said once: the marker leaves the address after the page has shown it, so a
	// reload does not say it again. Without script it stays, which is harmless.
	afterNavigate(() => {
		if (!page.url.searchParams.has('saved')) return;
		const url = new URL(page.url.href);
		url.searchParams.delete('saved');
		// The page's own address, locale prefix and all: resolve() takes route ids,
		// and a prefixed path is not one (CLAUDE.md, locale routing).
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		replaceState(url, page.state);
	});

	// The topics the portal offers, and any the subscriber chose that it no
	// longer does: a save posts the whole set, so a topic left undrawn would be
	// dropped by a save that did not mention it.
	let topics = $derived(
		data.gone
			? []
			: UPDATE_KINDS.filter((kind) => data.topics.includes(kind) || data.chosen.includes(kind))
	);
</script>

<!-- Same reasoning as the confirm page: the layout emits no default robots
     directive, and this URL carries a permanent credential in its query
     string, so it is the last page in the portal that should be indexable. -->
<Seo
	baseUrl={data.baseUrl}
	title={m.manage_title()}
	description={m.manage_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

{#if data.gone}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">{m.manage_gone_title()}</h1>
		<p data-testid="manage-gone" class={PAGE_LEAD}>
			{m.manage_gone_body()}
		</p>
		<!-- The way back, since leaving took one click and nothing confirmed it;
		     only while the subscribe page has something to offer. -->
		{#if !data.mailOff && data.topics.length > 0}
			<p class="mt-5">
				<a
					href={localizePath('/subscribe', data.locale)}
					data-testid="manage-subscribe-again"
					class="p-link"
				>
					{m.manage_subscribe_again()}
				</a>
			</p>
		{/if}
	</header>
{:else}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">{m.manage_title()}</h1>
		<p class={PAGE_LEAD}>{m.manage_intro()}</p>
		{#if data.saved}
			<p role="status" data-testid="manage-saved" class="mt-3 p-lead font-medium text-ink">
				{m.manage_saved()}
			</p>
		{/if}
	</header>

	<form method="POST" action="?/save" use:enhance class="mb-12 grid max-w-[624px] gap-10">
		<input type="hidden" name="token" value={data.token} />

		<!-- Not a labelled region: the group inside carries the name, and a
		     labelled section around it had it announced twice on the way in. -->
		<section>
			<h2 id="{id}-topics" class="p-group">{m.portal_subscribe_topics_title()}</h2>
			<p id="{id}-topics-hint" class="mt-1 mb-3 p-small text-ink-muted">
				{m.portal_subscribe_topics_hint()}
			</p>
			<div
				role="group"
				aria-labelledby="{id}-topics"
				aria-describedby="{id}-topics-hint{form?.field === 'topics' ? ` ${id}-topics-error` : ''}"
				class="grid gap-2"
			>
				{#each topics as topic (topic)}
					<ChoiceCard
						name="topics"
						value={topic}
						checked={data.chosen.includes(topic)}
						title={updateKindTopic(topic)}
						description={updateKindDescription(topic)}
						data-testid="manage-topic-{topic}"
					/>
				{/each}
			</div>
			{#if form?.field === 'topics'}
				<FieldError id="{id}-topics-error" class="mt-2">
					{m.subscribe_error_topics()}
				</FieldError>
			{/if}
		</section>

		<PortalField label={m.manage_language()}>
			{#snippet children({ id: fieldId, describedBy })}
				<!-- Drawn rather than native: the browser's arrow sat against the
				     field's edge. As wide as its longest language name, not the
				     column, with room on the right for the chevron. -->
				<div class="relative justify-self-start">
					<select
						id={fieldId}
						name="locale"
						aria-describedby={describedBy}
						data-testid="manage-locale"
						class="{PORTAL_INPUT_CLASS} w-auto min-w-48 cursor-pointer appearance-none pr-10"
					>
						{#each data.availableLocales as locale (locale)}
							<option value={locale} selected={locale === data.selectedLocale}>
								{endonym(locale)}
							</option>
						{/each}
					</select>
					<ChevronDown
						size={18}
						aria-hidden="true"
						class="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-muted"
					/>
				</div>
			{/snippet}
		</PortalField>

		<div>
			<Button type="submit" variant="action" data-testid="manage-save">
				{m.portal_subscribe_manage_save()}
			</Button>
		</div>
	</form>

	<!-- Apart from the form above and not the page's main button: it ends the
	     subscription, so it says so in words and sits where it cannot be hit
	     while saving. -->
	<form method="POST" action="?/unsubscribe" use:enhance class="mb-12 grid max-w-[624px] gap-3">
		<input type="hidden" name="token" value={data.token} />
		<p class="p-small text-ink-muted">{m.portal_subscribe_manage_stop_hint()}</p>
		<div>
			<Button type="submit" variant="secondary" data-testid="manage-unsubscribe">
				{m.portal_subscribe_manage_stop()}
			</Button>
		</div>
	</form>
{/if}
