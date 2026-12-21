<script lang="ts">
	import { PAGE_HEADER } from '#lib/components/portal/styles.ts';
	import { ArrowLeft } from '@lucide/svelte';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_agreement_list_title()}
	description={m.portal_agreement_list_title()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<header class={PAGE_HEADER}>
	<!-- The way back to the documents these agreements open; nothing in the
	     navigation is current inside /access. -->
	<a
		href={localizePath('/access', data.locale)}
		data-testid="agreement-back"
		class="mb-3 inline-flex items-center gap-1 p-small p-link"
	>
		<ArrowLeft size={16} aria-hidden="true" />{m.portal_access_title()}
	</a>
	<h1 class="p-title">{m.portal_agreement_list_title()}</h1>
</header>

{#if data.agreements.length === 0}
	<!-- Also where accepting the last one lands, so the way on is right here. -->
	<div data-testid="agreements-none" class="max-w-[62ch]">
		<p class="p-lead text-ink-muted">{m.portal_agreement_none()}</p>
		<p class="mt-5">
			<a href={localizePath('/access', data.locale)} class="p-link">{m.portal_agreement_back()}</a>
		</p>
	</div>
{:else}
	<ul role="list" class="grid max-w-[760px] gap-4">
		{#each data.agreements as agreement (agreement.templateId)}
			<li
				data-testid="agreement-{agreement.slug}"
				class="p-card flex flex-wrap items-center gap-x-5 gap-y-3 bg-panel px-6 py-5"
			>
				<div class="min-w-[min(260px,100%)] flex-1">
					<h2 class="p-group">{agreement.name ?? m.portal_agreement_untitled()}</h2>
					{#if agreement.description}
						<p class="mt-1 p-small text-ink-muted">{agreement.description}</p>
					{/if}
				</div>
				<!-- The page's one main action when there is one agreement; beside
				     others each is an equal choice, so none is the main button. -->
				<ActionLink
					href={localizePath(`/access/agreements/${agreement.templateId}`, data.locale)}
					variant={data.agreements.length === 1 ? 'action' : 'outline'}
					data-testid="agreement-open-{agreement.slug}"
				>
					{m.portal_access_read_and_sign()}
				</ActionLink>
			</li>
		{/each}
	</ul>
{/if}
