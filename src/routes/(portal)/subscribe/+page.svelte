<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import ChoiceCard from '$lib/components/portal/ChoiceCard.svelte';
	import PortalField from '$lib/components/portal/PortalField.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import { PORTAL_INPUT_CLASS } from '$lib/components/portal/styles';
	import Button from '$lib/components/ui/Button.svelte';
	import { UPDATE_KINDS, type UpdateKind } from '$lib/content-types';
	import { m } from '$lib/paraglide/messages.js';
	import { updateKindLabel } from '$lib/portal/words';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const KIND_DESCRIPTION: Record<UpdateKind, () => string> = {
		document: () => m.portal_subscribe_kind_document(),
		subprocessor: () => m.portal_subscribe_kind_subprocessor(),
		certification: () => m.portal_subscribe_kind_certification(),
		advisory: () => m.portal_subscribe_kind_advisory()
	};

	// The success payload has no choices to restore; a refusal always has.
	let refused = $derived(form && 'field' in form ? form : null);

	const id = $props.id();
</script>

<!-- Indexable, unlike the two token-bearing pages below it (backlog
     `SUBSCRIBE-INDEX`). The portal footer links it, so every indexed
     portal page links to it; `noindex` here also suppressed its canonical URL
     and its hreflang alternates and kept it out of the sitemap, which is a
     lot of SEO damage for a page that holds no secret. -->
<Seo
	baseUrl={data.baseUrl}
	title={m.portal_subscribe_title()}
	description={m.portal_subscribe_lead()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

{#if form?.submitted}
	<header class="pt-4 pb-8">
		<h1 class="p-title">{m.subscribe_submitted_title()}</h1>
		<p data-testid="subscribe-submitted" class="mt-3 max-w-[62ch] p-lead text-ink-muted">
			{m.subscribe_submitted_body()}
		</p>
	</header>
{:else}
	<header class="pt-4 pb-8">
		<h1 class="p-title">{m.portal_subscribe_title()}</h1>
		<p class="mt-3 max-w-[62ch] p-lead text-ink-muted">{m.portal_subscribe_lead()}</p>
	</header>

	<form method="POST" use:enhance class="mb-12 grid max-w-[624px] gap-10">
		<section aria-labelledby="{id}-topics">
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
					<!-- All selected on a fresh form. After a refusal the page is drawn from
					     what was submitted, so the choices survive without script too. -->
					<ChoiceCard
						name="topics"
						value={topic}
						checked={(refused?.topics ?? UPDATE_KINDS).includes(topic)}
						title={updateKindLabel(topic)}
						description={KIND_DESCRIPTION[topic]()}
						data-testid="subscribe-topic-{topic}"
					/>
				{/each}
			</div>
			{#if form?.field === 'topics'}
				<!-- A circle, not the warning triangle: a field error is not a notice
				     (spec §8, NOTICE-GLYPH-COLLISION). -->
				<p id="{id}-topics-error" class="mt-2 flex items-center gap-1.5 p-small text-danger">
					<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
					{m.subscribe_error_topics()}
				</p>
			{/if}
		</section>

		<section aria-labelledby="{id}-where" class="grid gap-3">
			<h2 id="{id}-where" class="p-group">{m.portal_subscribe_where_title()}</h2>
			<PortalField
				label={m.subscribe_email()}
				hint={m.portal_subscribe_email_hint()}
				error={form?.field === 'email' ? m.subscribe_error_email() : null}
			>
				{#snippet children({ id: fieldId, describedBy, invalid })}
					<input
						id={fieldId}
						type="email"
						name="email"
						value={refused?.email ?? ''}
						required
						autocomplete="email"
						aria-describedby={describedBy}
						aria-invalid={invalid ? 'true' : undefined}
						data-testid="subscribe-email"
						class={PORTAL_INPUT_CLASS}
					/>
				{/snippet}
			</PortalField>
		</section>

		<div class="grid gap-4">
			<p class="max-w-[62ch] p-small text-ink-muted">{m.portal_subscribe_explain()}</p>

			{#if form?.field === 'throttled'}
				<p data-testid="subscribe-throttled" class="flex items-center gap-1.5 p-small text-danger">
					<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
					{m.subscribe_error_throttled()}
				</p>
			{/if}

			<div>
				<Button type="submit" variant="action" data-testid="subscribe-submit"
					>{m.subscribe_submit()}</Button
				>
			</div>
		</div>
	</form>
{/if}
