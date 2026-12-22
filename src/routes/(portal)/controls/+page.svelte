<script lang="ts">
	import { PAGE_HEADER, REGISTER_WIDE } from '#lib/components/portal/styles.ts';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import Register from '#lib/components/portal/Register.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import StatusPill from '#lib/components/portal/StatusPill.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { CONTROL_STATUS_TONE, controlStatusLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// An evidence link always points at the unfiltered documents page, so the
	// row it names is there whatever filter the visitor last used.
	let documentsPath = $derived(localizePath('/documents', data.locale));

	// Below 900px the evidence column moves under the description, where a
	// narrow register has room for it (the home page's split, by the same rule).
	const WIDE = REGISTER_WIDE;
	// Fixed widths for the status and evidence columns, so each group's table
	// starts them at the same x when the tables are stacked, rather than wherever
	// that group's longest title put them (the documents page does the same).
	const STATUS = 'min-[600px]:w-40 min-[900px]:w-44';
	const EVIDENCE = `${WIDE} min-[900px]:w-64`;
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_nav_controls()}
	description={m.portal_controls_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.portal_nav_controls()}</h1>
</header>

{#each data.groups as group (group.id)}
	<!-- The id is where the home page's group rows land. -->
	<section id="group-{group.slug}" class="mb-12" data-testid="control-group-{group.slug}">
		<div class="mb-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
			<h2 class="flex flex-wrap items-baseline gap-x-3 p-group">
				{group.name}
				{#if group.isNameFallback}<FallbackNotice locale={group.nameLocale} />{/if}
			</h2>
			<span class="ml-auto p-small whitespace-nowrap text-ink-muted tabular">
				{m.portal_home_controls_in_place({
					count: group.inPlace,
					total: group.controls.length
				})}
			</span>
		</div>
		{#if group.description}
			<p class="mb-4 max-w-[62ch] p-small text-ink-muted">{group.description}</p>
		{:else}
			<div class="mb-4"></div>
		{/if}

		<Register
			caption={group.name}
			columns={[
				{ key: 'control', label: m.portal_controls_col_control() },
				{ key: 'status', label: m.portal_controls_col_status(), class: STATUS },
				...(group.hasEvidence
					? [{ key: 'evidence', label: m.portal_controls_col_evidence(), class: EVIDENCE }]
					: [])
			]}
		>
			{#each group.controls as item (item.id)}
				<tr id="control-{item.slug}" data-testid="control-{item.slug}">
					<td>
						<span class="block font-medium">{item.title}</span>
						{#if item.isTranslationFallback}
							<FallbackNotice locale={item.translationLocale} />
						{/if}
						{#if item.description}
							<span class="block p-small text-ink-muted">{item.description}</span>
						{/if}
						{#if item.evidence.length > 0}
							<span class="mt-1.5 block p-small min-[900px]:hidden">
								{#each item.evidence as evidence (evidence.id)}
									<a href="{documentsPath}#document-{evidence.slug}" class="p-link block">
										{evidence.title}
									</a>
								{/each}
							</span>
						{/if}
					</td>
					<td class="whitespace-nowrap {STATUS}">
						<StatusPill tone={CONTROL_STATUS_TONE[item.status]}>
							{controlStatusLabel(item.status)}
						</StatusPill>
					</td>
					{#if group.hasEvidence}
						<td class={EVIDENCE}>
							{#each item.evidence as evidence (evidence.id)}
								<a href="{documentsPath}#document-{evidence.slug}" class="p-link block">
									{evidence.title}
								</a>
							{:else}
								<span class="sr-only">{m.portal_controls_no_document()}</span>
							{/each}
						</td>
					{/if}
				</tr>
			{/each}
		</Register>
	</section>
{/each}
