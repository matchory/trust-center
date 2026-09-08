<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import type { ControlStatus } from '$lib/content-types';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const TONE: Record<ControlStatus, 'ok' | 'warn' | 'neutral'> = {
		implemented: 'ok',
		in_progress: 'warn',
		planned: 'neutral',
		not_applicable: 'neutral'
	};

	const LABEL: Record<ControlStatus, () => string> = {
		implemented: () => m.control_status_implemented(),
		in_progress: () => m.control_status_in_progress(),
		planned: () => m.control_status_planned(),
		not_applicable: () => m.control_status_not_applicable()
	};
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_controls()}
	description={m.controls_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<PageHeader size="lg" title={m.nav_controls()} description={m.controls_intro()} />

{#if data.groups.length === 0}
	<EmptyState data-testid="controls-empty" message={m.controls_empty()} />
{:else}
	{#each data.groups as group (group.id)}
		<section class="mb-10" data-testid="control-group-{group.slug}">
			<h2 class="mb-1 flex items-baseline gap-2 text-2xl font-medium">
				{group.name}
				{#if group.isNameFallback}<FallbackNotice locale={group.nameLocale} />{/if}
			</h2>
			{#if group.description}<p class="mb-3 text-ink-muted">{group.description}</p>{/if}

			<Panel flush>
				<ul class="divide-y divide-line">
					{#each group.controls as item (item.id)}
						<li class="p-4" data-testid="control-{item.slug}">
							<div class="flex flex-wrap items-baseline gap-3">
								<span class="font-medium">{item.title}</span>
								<Badge tone={TONE[item.status]}>{LABEL[item.status]()}</Badge>
								{#if item.isTranslationFallback}
									<FallbackNotice locale={item.translationLocale} />
								{/if}
							</div>

							{#if item.description}
								<p class="mt-1 text-base text-ink-muted">{item.description}</p>
							{/if}

							{#if item.evidence.length > 0}
								<p class="mt-2 text-base">
									<span class="text-ink-muted">{m.controls_evidence()}:</span>
									{#each item.evidence as evidence, index (evidence.id)}
										{#if index > 0}<span>, </span>{/if}
										<a
											href="{localizePath('/documents', data.locale)}#{evidence.slug}"
											class="text-accent underline underline-offset-4">{evidence.title}</a
										>
									{/each}
								</p>
							{/if}
						</li>
					{/each}
				</ul>
			</Panel>
		</section>
	{/each}
{/if}
