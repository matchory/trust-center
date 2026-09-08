<script lang="ts">
	import { enhance } from '$app/forms';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Field from '$lib/components/ui/Field.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import { UPDATE_KINDS } from '$lib/content-types';
	import { endonym } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import { updateKindLabel } from '$lib/portal/update-kinds';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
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
	<PageHeader size="lg" title={m.manage_gone_title()} />
	<p data-testid="manage-gone" class="max-w-prose">{m.manage_gone_body()}</p>
{:else}
	<PageHeader size="lg" title={m.manage_title()} description={m.manage_intro()} />

	<form method="POST" action="?/save" use:enhance class="max-w-xl space-y-4">
		<input type="hidden" name="token" value={data.token} />

		<fieldset>
			<legend class="mb-1 block text-base font-medium">{m.subscribe_topics()}</legend>
			{#each UPDATE_KINDS as topic (topic)}
				<label class="flex items-center gap-2 py-1">
					<input
						type="checkbox"
						name="topics"
						value={topic}
						data-testid="manage-topic-{topic}"
						checked={data.topics.includes(topic)}
						class="accent-accent"
					/>
					<span>{updateKindLabel(topic)}</span>
				</label>
			{/each}
			{#if form?.field === 'topics'}
				<p class="mt-1 text-base text-danger">{m.subscribe_error_topics()}</p>
			{/if}
		</fieldset>

		<Field label={m.manage_language()}>
			<Select name="locale" data-testid="manage-locale" class="justify-self-start">
				{#each data.availableLocales as locale (locale)}
					<option value={locale} selected={locale === data.selectedLocale}>{endonym(locale)}</option
					>
				{/each}
			</Select>
		</Field>

		<Button type="submit" variant="primary" data-testid="manage-save">{m.manage_save()}</Button>
	</form>

	<form method="POST" action="?/unsubscribe" use:enhance class="mt-8">
		<input type="hidden" name="token" value={data.token} />
		<Button type="submit" variant="danger" data-testid="manage-unsubscribe"
			>{m.manage_unsubscribe()}</Button
		>
	</form>
{/if}
