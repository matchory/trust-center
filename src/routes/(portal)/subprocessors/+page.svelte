<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import { formatDate } from '$lib/format';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// Intl rather than a country-name table: it names any ISO 3166-1 alpha-2
	// code in the visitor's language, and it is built into the platform.
	const countryName = (code: string) =>
		new Intl.DisplayNames([data.locale], { type: 'region' }).of(code) ?? code;
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_subprocessors()}
	description={m.subprocessors_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<PageHeader size="lg" title={m.nav_subprocessors()} description={m.subprocessors_intro()} />

{#if data.current.length === 0 && data.former.length === 0}
	<EmptyState data-testid="subprocessors-empty" message={m.subprocessors_empty()} />
{/if}

{#snippet table(rows: typeof data.current, heading: string, testId: string)}
	<section class="mb-10" data-testid={testId}>
		<h2 class="mb-3 text-xl font-medium">{heading}</h2>

		<!-- Not `admin/DataTable`: that component takes rows of scalars with a
		     search box and a row-actions column, and these cells stack four
		     values apiece. The radius clips because the wrapper scrolls —
		     `overflow-x: auto` makes the element a clipping box, which
		     `rounded border` on a `<table>` never is (spec §1). -->
		<div class="overflow-x-auto rounded-md border border-line bg-panel">
			<table class="w-full text-sm">
				<thead
					class="border-b border-line bg-panel-muted text-left text-[11px] font-medium tracking-[0.06em] text-ink-muted uppercase"
				>
					<tr>
						<th class="p-3">{m.admin_name()}</th>
						<th class="p-3">{m.subprocessors_country()}</th>
						<th class="p-3">{m.subprocessors_region()}</th>
						<th class="p-3">{m.subprocessors_purpose()}</th>
						<th class="p-3">{m.subprocessors_data()}</th>
						<th class="p-3">{m.subprocessors_dpa()}</th>
					</tr>
				</thead>
				<tbody class="divide-y divide-line">
					{#each rows as row (row.id)}
						<tr data-testid="subprocessor-{row.slug}">
							<td class="p-3">
								<span class="font-medium">{row.name}</span>
								{#if row.isPurposeFallback}<FallbackNotice locale={row.purposeLocale} />{/if}
								<span class="block text-xs text-ink-muted">{row.legalEntity}</span>
								{#if row.startedAt}
									<span class="block text-xs text-ink-muted"
										>{m.subprocessors_since({ date: formatDate(row.startedAt, data.locale) })}</span
									>
								{/if}
								{#if row.endedAt}
									<span class="block text-xs text-ink-muted"
										>{m.subprocessors_until({ date: formatDate(row.endedAt, data.locale) })}</span
									>
								{/if}
							</td>
							<td class="p-3">{countryName(row.country)}</td>
							<td class="p-3">{row.region}</td>
							<td class="p-3">{row.purpose}</td>
							<td class="p-3">{row.dataCategories}</td>
							<td class="p-3">
								{#if row.dpaUrl}
									<a
										href={row.dpaUrl}
										rel="noreferrer noopener external"
										target="_blank"
										class="text-accent underline"
									>
										{m.subprocessors_dpa()}
									</a>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
{/snippet}

{#if data.current.length > 0}
	{@render table(data.current, m.subprocessors_current(), 'subprocessors-current')}
{/if}

{#if data.former.length > 0}
	{@render table(data.former, m.subprocessors_former(), 'subprocessors-former')}
{/if}
