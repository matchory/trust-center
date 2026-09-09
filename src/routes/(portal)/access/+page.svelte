<script lang="ts">
	import Seo from '$lib/components/portal/Seo.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Panel from '$lib/components/ui/Panel.svelte';
	import { formatDate } from '$lib/format';
	import { localizePath } from '$lib/i18n/locale';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.access_title()}
	description={m.access_intro({ expiresAt: '' })}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<PageHeader
	size="lg"
	title={m.access_title()}
	description={data.expiresAt
		? m.access_intro({ expiresAt: formatDate(data.expiresAt, data.locale) })
		: undefined}
/>

{#if data.outstanding.length > 0}
	<!-- §9.1: one step is left, said where the requester actually looks. The
	     approval mail says it too, but a mailbox is not where somebody goes when
	     they wonder why their documents are not here.

	     A status callout is the one thing `Panel` cannot be: it is a neutral
	     surface by design, and this has to read as unfinished business. -->
	<p
		data-testid="grant-pending-acceptance"
		class="mb-6 max-w-prose rounded-md border border-warn bg-warn-surface p-4 text-base text-warn"
	>
		{m.access_pending_acceptance({ count: data.outstanding.length })}
		<a
			data-testid="access-open-agreements"
			href={localizePath('/access/agreements', data.locale)}
			class="font-medium underline">{m.agreements_title()}</a
		>
	</p>
{/if}

{#if data.documents.length === 0}
	<!-- Also what a requester whose request is still pending sees: there is
	     nothing to show them yet, and the mail tells them when there is. -->
	<EmptyState data-testid="access-empty" message={m.access_empty()} />
{:else}
	<Panel flush>
		<ul class="divide-y divide-line">
			{#each data.documents as doc (doc.documentId)}
				<li
					class="flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
					data-testid="access-document-{doc.slug}"
				>
					<div class="min-w-0 flex-1">
						<p class="font-medium">{doc.title}</p>
						{#if doc.summary}<p class="mt-1 text-base text-ink-muted">{doc.summary}</p>{/if}
					</div>

					{#if doc.fileId}
						<span class="text-base text-ink-muted">
							{m.documents_version({ version: doc.version ?? 0 })}
						</span>
						<Button
							variant="primary"
							data-testid="access-download-{doc.slug}"
							href={localizePath(`/access/documents/${doc.fileId}`, data.locale)}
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
{/if}

{#if data.records.length > 0}
	<!-- §10.3: the record reaches them by mail, and it is also here — a mailbox
	     they no longer have is not where evidence of a contract should live.

	     `Panel`'s heading rather than a second `PageHeader`: this section used
	     `SectionHeading` too, which put a second <h1> on the page. -->
	<div class="mt-10">
		<Panel flush title={m.access_records_title()}>
			<ul class="divide-y divide-line">
				{#each data.records as record (record.acceptanceId)}
					<li
						class="flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
						data-testid="access-record-{record.slug}"
					>
						<div class="min-w-0 flex-1">
							<p class="font-medium">{record.name}</p>
							<p class="mt-1 text-base text-ink-muted">
								{m.access_record_accepted_at({
									acceptedAt: formatDate(record.acceptedAt, data.locale)
								})}
							</p>
						</div>

						<span class="text-base text-ink-muted">
							{m.documents_version({ version: record.version })}
						</span>
						<Button
							data-testid="access-record-download-{record.slug}"
							href={localizePath(`/access/records/${record.acceptanceId}`, data.locale)}
						>
							{m.access_record_link()}
						</Button>
					</li>
				{/each}
			</ul>
		</Panel>
	</div>
{/if}
