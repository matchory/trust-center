<script lang="ts">
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.agreements_title()}
	description={m.agreements_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<PageHeader size="lg" title={m.agreements_title()} description={m.agreements_intro()} />

{#if data.agreements.length === 0}
	<EmptyState data-testid="agreements-none" message={m.agreements_none()} />
{:else}
	<Panel flush>
		<ul class="divide-y divide-line">
			{#each data.agreements as agreement (agreement.templateId)}
				<li
					class="flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
					data-testid="agreement-{agreement.slug}"
				>
					<div class="min-w-0 flex-1">
						<p class="font-medium">{agreement.name ?? agreement.slug}</p>
						{#if agreement.description}
							<p class="mt-1 text-base text-ink-muted">{agreement.description}</p>
						{/if}
					</div>

					<Button
						variant="primary"
						href={localizePath(`/access/agreements/${agreement.templateId}`, data.locale)}
						data-testid="agreement-open-{agreement.slug}"
					>
						{m.agreement_accept()}
					</Button>
				</li>
			{/each}
		</ul>
	</Panel>
{/if}
