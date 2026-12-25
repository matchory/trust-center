<script lang="ts">
	import { PAGE_HEADER, REGISTER_WIDE } from '#lib/components/portal/styles.ts';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import Register from '#lib/components/portal/Register.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import VendorLogo from '#lib/components/VendorLogo.svelte';
	import { formatDay } from '#lib/format.ts';
	import { countryName } from '#lib/countries.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let withAgreement = $derived([...data.current, ...data.former].some((row) => row.dpaUrl));

	const WIDE = REGISTER_WIDE;
	const PURPOSE = `${WIDE} min-[900px]:w-[27%]`;
	const DATA = `${WIDE} min-[900px]:w-[22%]`;
	const WHERE = `${WIDE} min-[900px]:w-44`;
	const AGREEMENT = `${WIDE} min-[900px]:w-52`;
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_subprocessors()}
	description={m.portal_subprocessors_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.nav_subprocessors()}</h1>
	{#if !data.mailOff}
		<p class="p-noprint mt-3">
			<a href={localizePath('/subscribe', data.locale)} class="p-link">
				{m.portal_subprocessors_subscribe_link()}
			</a>
		</p>
	{/if}
</header>

{#if data.current.length === 0 && data.former.length === 0}
	<p data-testid="subprocessors-empty" class="text-ink-muted">{m.portal_subprocessors_empty()}</p>
{/if}

{#snippet agreement(row: (typeof data.current)[number])}
	{#if row.dpaUrl}
		<a
			href={row.dpaUrl}
			rel="noreferrer noopener external"
			target="_blank"
			aria-label={m.portal_subprocessors_agreement_label({
				label: m.portal_subprocessors_agreement_link(),
				name: row.name
			})}
			class="p-link p-print-href"
		>
			{m.portal_subprocessors_agreement_link()}
		</a>
	{/if}
{/snippet}

{#snippet register(
	rows: typeof data.current,
	caption: string,
	testId: string,
	heading: string | null
)}
	<section class="mb-12" data-testid={testId}>
		{#if heading}<h2 class="mb-4 p-group">{heading}</h2>{/if}
		<Register
			{caption}
			columns={[
				{ key: 'company', label: m.portal_subprocessors_col_company() },
				{ key: 'purpose', label: m.portal_subprocessors_col_purpose(), class: PURPOSE },
				{ key: 'data', label: m.portal_subprocessors_col_data(), class: DATA },
				{ key: 'where', label: m.portal_subprocessors_col_where(), class: WHERE },
				...(withAgreement
					? [{ key: 'agreement', label: m.portal_subprocessors_col_agreement(), class: AGREEMENT }]
					: [])
			]}
		>
			{#each rows as row (row.id)}
				{@const lang = row.isPurposeFallback ? row.purposeLocale : undefined}
				<tr id="subprocessor-{row.slug}" data-testid="subprocessor-{row.slug}">
					<td class="align-top">
						<span class="flex items-center gap-3">
							<VendorLogo url={row.logoUrl} name={row.name} size="sm" />
							<span class="font-medium">{row.name}</span>
						</span>
						{#if row.isPurposeFallback}<FallbackNotice locale={row.purposeLocale} />{/if}
						{#if row.legalEntity !== row.name}
							<span class="block p-small text-ink-muted">{row.legalEntity}</span>
						{/if}
						{#if row.startedAt}
							<span class="block p-small text-ink-muted">
								{(row.startedAt.getTime() > data.renderedAt
									? m.subprocessors_from
									: m.subprocessors_since)({ date: formatDay(row.startedAt, data.locale) })}
							</span>
						{/if}
						{#if row.endedAt}
							<span class="block p-small text-ink-muted">
								{m.subprocessors_until({ date: formatDay(row.endedAt, data.locale) })}
							</span>
						{/if}
						<dl class="mt-3 grid gap-2 p-small min-[900px]:hidden">
							<div>
								<dt class="font-medium">{m.portal_subprocessors_col_purpose()}</dt>
								<dd {lang} class="text-ink-muted">{row.purpose}</dd>
							</div>
							<div>
								<dt class="font-medium">{m.portal_subprocessors_col_data()}</dt>
								<dd {lang} class="text-ink-muted">{row.dataCategories}</dd>
							</div>
							<div>
								<dt class="font-medium">{m.portal_subprocessors_col_where()}</dt>
								<dd class="text-ink-muted">
									{countryName(row.country, data.locale)}, {row.region}
								</dd>
							</div>
							{#if row.dpaUrl}
								<div>
									<dt class="font-medium">{m.portal_subprocessors_col_agreement()}</dt>
									<dd>{@render agreement(row)}</dd>
								</div>
							{/if}
						</dl>
					</td>
					<td {lang} class="align-top {WIDE}">{row.purpose}</td>
					<td {lang} class="align-top {WIDE}">{row.dataCategories}</td>
					<td class="align-top {WIDE}">
						<span class="block">{countryName(row.country, data.locale)}</span>
						<span class="block p-small text-ink-muted">{row.region}</span>
					</td>
					{#if withAgreement}
						<td class="align-top {WIDE}">{@render agreement(row)}</td>
					{/if}
				</tr>
			{/each}
		</Register>
	</section>
{/snippet}

{#if data.current.length > 0}
	{@render register(
		data.current,
		m.portal_subprocessors_current_caption(),
		'subprocessors-current',
		null
	)}
{/if}

{#if data.former.length > 0}
	{@render register(
		data.former,
		m.portal_subprocessors_former_title(),
		'subprocessors-former',
		m.portal_subprocessors_former_title()
	)}
{/if}
