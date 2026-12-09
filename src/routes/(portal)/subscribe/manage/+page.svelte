<script lang="ts">
	import FieldError from '#lib/components/portal/FieldError.svelte';
	import { enhance } from '$app/forms';
	import ChoiceCard from '#lib/components/portal/ChoiceCard.svelte';
	import PortalField from '#lib/components/portal/PortalField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { PAGE_HEADER, PAGE_LEAD, PORTAL_INPUT_CLASS } from '#lib/components/portal/styles.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { endonym } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { updateKindDescription, updateKindLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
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
	</header>
{:else}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">{m.manage_title()}</h1>
		<p class={PAGE_LEAD}>{m.manage_intro()}</p>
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
				{#each UPDATE_KINDS as topic (topic)}
					<ChoiceCard
						name="topics"
						value={topic}
						checked={data.topics.includes(topic)}
						title={updateKindLabel(topic)}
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
				<select
					id={fieldId}
					name="locale"
					aria-describedby={describedBy}
					data-testid="manage-locale"
					class="{PORTAL_INPUT_CLASS} justify-self-start"
				>
					{#each data.availableLocales as locale (locale)}
						<option value={locale} selected={locale === data.selectedLocale}>
							{endonym(locale)}
						</option>
					{/each}
				</select>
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
