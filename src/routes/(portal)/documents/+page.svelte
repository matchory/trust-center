<script lang="ts">
	import FallbackNotice from '$lib/components/portal/FallbackNotice.svelte';
	import Seo from '$lib/components/portal/Seo.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { fileValidity, formatBytes, formatDate, type FileValidity } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const TONE: Record<FileValidity, 'ok' | 'warn' | 'danger' | 'neutral'> = {
		current: 'ok',
		expiring: 'warn',
		expired: 'danger',
		'not-yet-valid': 'neutral'
	};

	const LABEL: Record<FileValidity, () => string> = {
		current: () => m.documents_status_current(),
		expiring: () => m.documents_status_expiring(),
		expired: () => m.documents_status_expired(),
		'not-yet-valid': () => m.documents_status_not_yet_valid()
	};
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.nav_documents()}
	description={m.documents_intro()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
/>

<PageHeader size="lg" title={m.nav_documents()} description={m.documents_intro()} />

{#if data.categories.length === 0}
	<EmptyState data-testid="documents-empty" message={m.documents_empty()} />
{:else}
	{#each data.categories as category (category.id)}
		<!-- The heading stays outside the Panel: `Panel`'s title is a string prop,
		     and a category name can carry a FallbackNotice beside it. -->
		<section class="mb-10" data-testid="category-{category.slug}">
			<h2 class="mb-3 flex items-baseline gap-2 text-2xl font-medium">
				{category.name}
				{#if category.isNameFallback}<FallbackNotice locale={category.nameLocale} />{/if}
			</h2>

			<Panel flush>
				<ul class="divide-y divide-line">
					{#each category.documents as doc (doc.id)}
						{@const validity = doc.file ? fileValidity(doc.file) : null}
						<li
							class="flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
							id={doc.slug}
							data-testid="document-{doc.slug}"
						>
							<div class="min-w-0 flex-1">
								<p class="font-medium">
									{doc.title}
									{#if doc.isTranslationFallback}
										<FallbackNotice locale={doc.translationLocale} />
									{/if}
								</p>
								{#if doc.summary}<p class="mt-1 text-base text-ink-muted">{doc.summary}</p>{/if}
							</div>

							{#if doc.tier === 'request'}
								<!-- The read model gives a gated row no file, so there is nothing here
								     that could become a download URL. -->
								<Badge>{m.documents_tier_request()}</Badge>
								<Button
									variant="primary"
									data-testid="request-access-{doc.slug}"
									href={localizePath('/request', data.locale)}
								>
									{m.documents_request_access()}
								</Button>
							{:else if doc.tier === 'nda'}
								<!-- The read model gives a gated row no file here either. The tier
								     still states its condition, but it is a route now rather than a
								     dead end: 3b can honour it. -->
								<Badge>{m.documents_tier_nda()}</Badge>
								<span class="text-base text-ink-muted">{m.documents_nda_notice()}</span>
								<Button
									variant="primary"
									data-testid="request-access-{doc.slug}"
									href={localizePath('/request', data.locale)}
								>
									{m.documents_request_access()}
								</Button>
							{:else if doc.file && validity}
								<Badge tone={TONE[validity]}>{LABEL[validity]()}</Badge>
								<span class="text-base text-ink-muted">
									{m.documents_version({ version: doc.file.version })} ·
									{formatBytes(doc.file.sizeBytes, data.locale)}
									{#if doc.file.validUntil}
										· {m.documents_valid_until({
											date: formatDate(doc.file.validUntil, data.locale)
										})}
									{/if}
								</span>
								{#if doc.isFileFallback}<FallbackNotice locale={doc.file.locale} />{/if}
								<Button
									variant="primary"
									data-testid="download-{doc.slug}"
									href="/api/documents/{doc.file.id}"
								>
									{m.documents_download()}
								</Button>
							{:else}
								<span class="text-base text-ink-muted">{m.documents_no_file()}</span>
							{/if}
						</li>
					{/each}
				</ul>
			</Panel>
		</section>
	{/each}
{/if}
