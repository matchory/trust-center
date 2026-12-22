<script lang="ts">
	import { Download } from '@lucide/svelte';
	import { PAGE_HEADER, PAGE_LEAD, REGISTER_WIDE } from '#lib/components/portal/styles.ts';
	import AccessPill from '#lib/components/portal/AccessPill.svelte';
	import FallbackNotice from '#lib/components/portal/FallbackNotice.svelte';
	import Register from '#lib/components/portal/Register.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import StatusPill from '#lib/components/portal/StatusPill.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { DOCUMENT_TIERS, type DocumentTier } from '#lib/content-types.ts';
	import { fileValidity, formatBytes, formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { documentAction } from '#lib/portal/document-action.ts';
	import { tierLabel, VALIDITY_PILL } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let documentsPath = $derived(localizePath('/documents', data.locale));
	// The lead explains only what the page holds: how gated documents are
	// reached when there are any, and the agreement step when one needs it.
	let hasGated = $derived(data.tiers.some((item) => item.tier !== 'public'));
	let hasPublic = $derived(data.tiers.some((item) => item.tier === 'public'));
	let hasNda = $derived(data.tiers.some((item) => item.tier === 'nda'));

	/** A tier link toggles that tier; the order stays the canonical one, so the URL is stable. */
	function toggleHref(tier: DocumentTier): string {
		const next = data.active.includes(tier)
			? data.active.filter((item) => item !== tier)
			: DOCUMENT_TIERS.filter((item) => item === tier || data.active.includes(item));
		return next.length === 0
			? documentsPath
			: `${documentsPath}?${next.map((item) => `access=${item}`).join('&')}`;
	}

	/** Only a file with dates has a validity to state; the rest would read "Current" for nothing. */
	function hasDates(file: { validFrom: Date | null; validUntil: Date | null } | null): boolean {
		return file !== null && (file.validFrom !== null || file.validUntil !== null);
	}

	const FILTER_LINK =
		'inline-flex items-center rounded-full border px-3 py-1 p-small font-medium transition-colors';

	// Below 900px five columns leave the title a word per line, so the register
	// keeps the document and its action, and what the hidden columns said moves
	// under the title (the same split the home page makes).
	const WIDE = REGISTER_WIDE;
	// Fixed widths for every column but the document, so the same column starts
	// at the same place in each category's register instead of wherever that
	// table's longest cell put it.
	const ACCESS = `${WIDE} min-[900px]:w-44`;
	const VALIDITY = `${WIDE} min-[900px]:w-48`;
	const UPDATED = `${WIDE} min-[900px]:w-36`;
	const ACTION = `${WIDE} min-[900px]:w-60`;
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_documents()}
	description={m.portal_documents_description()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.nav_documents()}</h1>
	{#if hasGated}
		<p class={PAGE_LEAD} data-testid="documents-lead">
			{#if hasPublic}
				{m.portal_documents_lead_public()}
				{m.portal_documents_lead_others()}
			{:else}
				{m.portal_documents_lead_gated()}
			{/if}
			{#if hasNda}{m.portal_documents_lead_nda()}{/if}
		</p>
	{/if}
	{#if data.publicPack}
		<!-- The home page's pack, here too, where a visitor looks for "download
		     everything". A plain native POST, as there: the answer is the archive.
		     `from` names this page, so a busy server sends the visitor back here. -->
		<form
			method="POST"
			action={localizePath('/documents/pack', data.locale)}
			class="p-noprint mt-6"
		>
			<input type="hidden" name="from" value="documents" />
			<Button type="submit" variant="secondary" data-testid="documents-public-pack">
				<Download size={16} aria-hidden="true" />{m.portal_home_public_pack()}
			</Button>
		</form>
		{#if data.packBusy}
			<p
				role="status"
				class="p-noprint mt-3 max-w-[46ch] p-small"
				data-testid="documents-public-pack-busy"
			>
				{m.portal_home_public_pack_busy()}
			</p>
		{/if}
	{/if}
</header>

{#if data.tiers.length > 1}
	<!-- Links rather than form controls: the filter works without script and the
	     response stays cacheable per URL. -->
	<nav aria-label={m.portal_documents_filter_label()} class="p-noprint mb-8">
		<ul role="list" class="flex flex-wrap gap-2">
			<li>
				<a
					href={documentsPath}
					data-testid="documents-filter-all"
					aria-current={data.active.length === 0 ? 'true' : undefined}
					class="{FILTER_LINK} {data.active.length === 0
						? 'border-accent bg-accent-surface text-accent'
						: 'border-line text-ink-muted hover:border-line-strong hover:text-ink'}"
				>
					{m.portal_documents_filter_all()}
				</a>
			</li>
			{#each data.tiers as item (item.tier)}
				{@const current = data.active.includes(item.tier)}
				<li>
					<a
						href={toggleHref(item.tier)}
						data-testid="documents-filter-{item.tier}"
						aria-current={current ? 'true' : undefined}
						class="{FILTER_LINK} {current
							? 'border-accent bg-accent-surface text-accent'
							: 'border-line text-ink-muted hover:border-line-strong hover:text-ink'}"
					>
						{m.portal_documents_filter_option({
							label: tierLabel(item.tier, 'list'),
							count: item.count
						})}
					</a>
				</li>
			{/each}
		</ul>
	</nav>
{/if}

{#if data.categories.length === 0}
	<p data-testid="documents-filter-empty" class="text-ink-muted">
		{m.portal_documents_filter_empty()}
		<a href={documentsPath} class="p-link">{m.portal_documents_filter_clear()}</a>
	</p>
{/if}

{#each data.categories as category (category.id)}
	{@const dated = category.documents.some((item) => hasDates(item.file))}
	<section class="mb-12" data-testid="category-{category.slug}">
		<h2 class="mb-4 flex flex-wrap items-baseline gap-x-3 p-group">
			{category.name}
			{#if category.isNameFallback}<FallbackNotice locale={category.nameLocale} />{/if}
		</h2>

		<Register
			caption={category.name}
			fixed
			columns={[
				{ key: 'document', label: m.portal_home_col_document() },
				{ key: 'access', label: m.portal_home_col_access(), class: ACCESS },
				...(dated
					? [{ key: 'validity', label: m.portal_documents_col_validity(), class: VALIDITY }]
					: []),
				{ key: 'updated', label: m.portal_home_col_updated(), class: UPDATED },
				{ key: 'action', label: m.portal_home_col_action(), hidden: true, class: ACTION }
			]}
		>
			{#each category.documents as doc (doc.id)}
				{@const validity = doc.file && hasDates(doc.file) ? fileValidity(doc.file) : null}
				{@const offered = documentAction(
					{ id: doc.id, tier: doc.tier, fileId: doc.file?.id ?? null },
					data.locale
				)}
				{#snippet action(primary: boolean)}
					<!-- Drawn twice, one copy per layout; test ids and the size go on the wide
					     copy only, so a test id is never two elements. -->
					{#if offered?.kind === 'download'}
						{#if primary && doc.file}
							<span class="p-small text-ink-muted">
								{formatBytes(doc.file.sizeBytes, data.locale)}
							</span>
						{/if}
						<a
							href={offered.href}
							data-testid={primary ? `download-${doc.slug}` : undefined}
							aria-label="{m.portal_home_download_pdf()}, {doc.title}"
							class="p-link p-print-href{primary ? ' ml-3' : ''}"
						>
							{m.portal_home_download_pdf()}
						</a>
					{:else if offered}
						<a
							href={offered.href}
							data-testid={primary ? `request-access-${doc.slug}` : undefined}
							aria-label="{m.documents_request_access()}, {doc.title}"
							class="p-link"
						>
							{m.documents_request_access()}
						</a>
					{/if}
				{/snippet}
				<tr id="document-{doc.slug}" data-testid="document-{doc.slug}">
					<td>
						<span class="block font-medium">
							{doc.title}
							{#if doc.isTranslationFallback}
								<FallbackNotice locale={doc.translationLocale} />
							{/if}
						</span>
						{#if doc.summary}
							<span class="block p-small text-ink-muted">{doc.summary}</span>
						{/if}
						{#if doc.file && doc.isFileFallback}<FallbackNotice locale={doc.file.locale} />{/if}
						<span class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 min-[900px]:hidden">
							<AccessPill tier={doc.tier} where="list" />
							{#if validity}<StatusPill tone={VALIDITY_PILL[validity].tone}>
									{VALIDITY_PILL[validity].label()}
								</StatusPill>{/if}
							{#if validity && doc.file?.validUntil}
								<span class="p-small text-ink-muted">
									{m.documents_valid_until({
										date: formatDay(doc.file.validUntil, data.locale)
									})}
								</span>
							{/if}
							<span class="p-small text-ink-muted">
								{m.portal_home_col_updated()}
								<time datetime={doc.updatedAt.toISOString()}>
									{formatDay(doc.updatedAt, data.locale)}
								</time>
							</span>
						</span>
						<!-- Not drawn at all when the row has nothing to offer (a public document
						     with no file in this language): an empty wrapper would still add its
						     margin under the row. -->
						{#if offered}
							<span class="mt-2 block min-[900px]:hidden" data-testid="narrow-action-{doc.slug}">
								{@render action(false)}
							</span>
						{/if}
					</td>
					<td class={WIDE}><AccessPill tier={doc.tier} where="list" /></td>
					{#if dated}
						<td class={WIDE}>
							{#if validity && doc.file}
								<StatusPill tone={VALIDITY_PILL[validity].tone}>
									{VALIDITY_PILL[validity].label()}
								</StatusPill>
								{#if doc.file.validUntil}
									<span class="mt-1 block p-small whitespace-nowrap text-ink-muted">
										{m.documents_valid_until({
											date: formatDay(doc.file.validUntil, data.locale)
										})}
									</span>
								{/if}
							{/if}
						</td>
					{/if}
					<td class="whitespace-nowrap text-ink-muted {WIDE}">
						<time datetime={doc.updatedAt.toISOString()}>
							{formatDay(doc.updatedAt, data.locale)}
						</time>
					</td>
					<td class="text-right whitespace-nowrap {ACTION}">{@render action(true)}</td>
				</tr>
			{/each}
		</Register>
	</section>
{/each}
