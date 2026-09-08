<script lang="ts">
	import { enhance } from '$app/forms';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Field from '$lib/components/ui/Field.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { UPDATE_KINDS } from '$lib/content-types';
	import { m } from '$lib/paraglide/messages.js';
	import { updateKindLabel } from '$lib/portal/update-kinds';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<!-- Indexable, unlike the two token-bearing pages below it (backlog
     `SUBSCRIBE-INDEX`). It is a `PORTAL_SECTIONS` entry, so every indexed
     portal page links to it; `noindex` here also suppressed its canonical URL
     and its hreflang alternates and kept it out of the sitemap, which is a
     lot of SEO damage for a page that holds no secret. -->
<Seo
	baseUrl={data.baseUrl}
	title={m.subscribe_title()}
	description={m.subscribe_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

{#if form?.submitted}
	<PageHeader size="lg" title={m.subscribe_submitted_title()} />
	<p data-testid="subscribe-submitted" class="max-w-prose">{m.subscribe_submitted_body()}</p>
{:else}
	<PageHeader size="lg" title={m.subscribe_title()} description={m.subscribe_intro()} />

	<form method="POST" use:enhance class="max-w-xl space-y-4">
		<Field
			label={m.subscribe_email()}
			error={form?.field === 'email' ? m.subscribe_error_email() : null}
		>
			<Input
				name="email"
				type="email"
				required
				autocomplete="email"
				data-testid="subscribe-email"
			/>
		</Field>

		<fieldset>
			<legend class="mb-1 block text-base font-medium">{m.subscribe_topics()}</legend>
			{#each UPDATE_KINDS as topic (topic)}
				<label class="flex items-center gap-2 py-1">
					<input
						type="checkbox"
						name="topics"
						value={topic}
						data-testid="subscribe-topic-{topic}"
						class="accent-accent"
					/>
					<span>{updateKindLabel(topic)}</span>
				</label>
			{/each}
			{#if form?.field === 'topics'}
				<p class="mt-1 text-base text-danger">{m.subscribe_error_topics()}</p>
			{/if}
		</fieldset>

		{#if form?.field === 'throttled'}
			<p data-testid="subscribe-throttled" class="text-base text-danger">
				{m.subscribe_error_throttled()}
			</p>
		{/if}

		<Button type="submit" variant="primary" data-testid="subscribe-submit"
			>{m.subscribe_submit()}</Button
		>
	</form>
{/if}
