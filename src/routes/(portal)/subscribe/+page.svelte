<script lang="ts">
	import MailOffNotice from '#lib/components/portal/MailOffNotice.svelte';
	import FieldError from '#lib/components/portal/FieldError.svelte';
	import { enhance } from '$app/forms';
	import ChoiceCard from '#lib/components/portal/ChoiceCard.svelte';
	import PortalField from '#lib/components/portal/PortalField.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { PAGE_HEADER, PAGE_LEAD, PORTAL_INPUT_CLASS } from '#lib/components/portal/styles.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { updateKindDescription, updateKindTopic } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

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
	description={data.mailOff ? m.portal_mail_off() : m.portal_subscribe_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

{#if form?.submitted}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">
			{data.mailOff ? m.portal_mail_off_title() : m.subscribe_submitted_title()}
		</h1>
		{#if data.mailOff}
			<div class="mt-4"><MailOffNotice contactEmail={data.branding.contactEmail} /></div>
		{:else}
			<p data-testid="subscribe-submitted" class={PAGE_LEAD}>
				{m.subscribe_submitted_body()}
			</p>
		{/if}
	</header>
{:else}
	<header class={PAGE_HEADER}>
		<h1 class="p-title">{m.portal_subscribe_title()}</h1>
		{#if data.mailOff}
			<div class="mt-4"><MailOffNotice contactEmail={data.branding.contactEmail} /></div>
		{/if}
	</header>

	{#if !data.mailOff && data.topics.length === 0}
		<!-- Nothing the portal shows has updates to announce yet, so a topic would
		     be a subscription to nothing. Nothing links here in this state. -->
		<p data-testid="subscribe-nothing" class="max-w-[62ch] p-lead text-ink-muted">
			{m.portal_subscribe_nothing()}
		</p>
	{:else if !data.mailOff}
		<form method="POST" use:enhance class="mb-12 grid max-w-[624px] gap-10">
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
					{#each data.topics as topic (topic)}
						<!-- All selected on a fresh form. After a refusal the page is drawn from
						     what was submitted, so the choices survive without script too. -->
						<ChoiceCard
							name="topics"
							value={topic}
							checked={(refused?.topics ?? data.topics).includes(topic)}
							title={updateKindTopic(topic)}
							description={updateKindDescription(topic)}
							data-testid="subscribe-topic-{topic}"
						/>
					{/each}
				</div>
				{#if form?.field === 'topics'}
					<!-- A circle, not the warning triangle: a field error is not a notice
					     (spec §8, NOTICE-GLYPH-COLLISION). -->
					<FieldError id="{id}-topics-error" class="mt-2">
						{m.subscribe_error_topics()}
					</FieldError>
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
					<FieldError data-testid="subscribe-throttled">
						{m.subscribe_error_throttled()}
					</FieldError>
				{/if}

				<div>
					<Button type="submit" variant="action" data-testid="subscribe-submit">
						{m.subscribe_submit()}
					</Button>
				</div>
			</div>
		</form>
	{/if}
{/if}
