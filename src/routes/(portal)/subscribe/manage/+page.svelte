<script lang="ts">
	import { enhance } from '$app/forms';
	import { CircleAlert } from '@lucide/svelte';
	import ChoiceCard from '$lib/components/portal/ChoiceCard.svelte';
	import PortalField from '$lib/components/portal/PortalField.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import { PORTAL_INPUT_CLASS } from '$lib/components/portal/styles';
	import Button from '$lib/components/ui/Button.svelte';
	import { UPDATE_KINDS, type UpdateKind } from '$lib/content-types';
	import { endonym } from '$lib/i18n/locale';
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
	<header class="pt-4 pb-8">
		<h1 class="p-title">{m.manage_gone_title()}</h1>
		<p data-testid="manage-gone" class="mt-3 max-w-[62ch] p-lead text-ink-muted">
			{m.manage_gone_body()}
		</p>
	</header>
{:else}
	<header class="pt-4 pb-8">
		<h1 class="p-title">{m.manage_title()}</h1>
		<p class="mt-3 max-w-[62ch] p-lead text-ink-muted">{m.manage_intro()}</p>
	</header>

	<form method="POST" action="?/save" use:enhance class="mb-12 grid max-w-[624px] gap-10">
		<input type="hidden" name="token" value={data.token} />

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
					<ChoiceCard
						name="topics"
						value={topic}
						checked={data.topics.includes(topic)}
						title={updateKindLabel(topic)}
						description={KIND_DESCRIPTION[topic]()}
						data-testid="manage-topic-{topic}"
					/>
				{/each}
			</div>
			{#if form?.field === 'topics'}
				<p id="{id}-topics-error" class="mt-2 flex items-center gap-1.5 p-small text-danger">
					<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
					{m.subscribe_error_topics()}
				</p>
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
						<option value={locale} selected={locale === data.selectedLocale}
							>{endonym(locale)}</option
						>
					{/each}
				</select>
			{/snippet}
		</PortalField>

		<div>
			<Button type="submit" variant="action" data-testid="manage-save"
				>{m.portal_subscribe_manage_save()}</Button
			>
		</div>
	</form>

	<!-- Apart from the form above and not the page's main button: it ends the
	     subscription, so it says so in words and sits where it cannot be hit
	     while saving. -->
	<form method="POST" action="?/unsubscribe" use:enhance class="mb-12 grid max-w-[624px] gap-3">
		<input type="hidden" name="token" value={data.token} />
		<p class="p-small text-ink-muted">{m.portal_subscribe_manage_stop_hint()}</p>
		<div>
			<Button type="submit" variant="secondary" data-testid="manage-unsubscribe"
				>{m.portal_subscribe_manage_stop()}</Button
			>
		</div>
	</form>
{/if}
