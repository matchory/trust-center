<script lang="ts">
	import { PAGE_HEADER, PAGE_LEAD, REGISTER_WIDE } from '#lib/components/portal/styles.ts';
	import { Download } from '@lucide/svelte';
	import { afterNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import ActionLink from '#lib/components/portal/ActionLink.svelte';
	import Register from '#lib/components/portal/Register.svelte';
	import Seo from '#lib/components/portal/Seo.svelte';
	import StatusPill from '#lib/components/portal/StatusPill.svelte';
	import { formatDay } from '#lib/format.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// Said once: the marker leaves the address after the page has shown it, so a
	// reload does not say it again. Without script it stays, which is harmless.
	afterNavigate(() => {
		if (!page.url.searchParams.has('confirmed')) return;
		const url = new URL(page.url.href);
		url.searchParams.delete('confirmed');
		// The page's own address, locale prefix and all: resolve() takes route ids,
		// and a prefixed path is not one (CLAUDE.md, locale routing).
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		replaceState(url, page.state);
	});

	let agreementsHref = $derived(localizePath('/access/agreements', data.locale));
	let requestHref = $derived(localizePath('/request', data.locale));
	// One row either way; only a waiting one has something its reader can do.
	let heldBack = $derived([
		...data.waiting.map((doc) => ({ ...doc, waiting: true })),
		...data.unavailable.map((doc) => ({ ...doc, waiting: false }))
	]);
	let hasRows = $derived(data.documents.length > 0 || heldBack.length > 0);

	// An invitation may carry an address and nothing else, so the sentences that
	// name the person and their company are said only when both are known:
	// "Shared with  at ." is what the page read otherwise.
	let identified = $derived(
		data.requester?.name && data.requester.company
			? { name: data.requester.name, company: data.requester.company }
			: null
	);
	// "Shared with" only once something is: a document still waiting on an
	// agreement has not been, so a page of waiting rows alone does not say it.
	let sharedWith = $derived(data.documents.length > 0 ? identified : null);

	// A marker no translation contains, so the date can be drawn in its own
	// weight wherever the language puts it.
	const MARK = '\u0001';

	// The soonest end across the requester's documents. "Your access ends" only
	// when every one of them ends that day; otherwise the date is when some of
	// them do, and the sentence says exactly that.
	let ends = $derived(
		(data.endsTogether ? m.portal_access_ends : m.portal_access_ends_some)({ date: MARK }).split(
			MARK
		)
	);
	let contact = $derived(
		m.portal_access_nothing_contact({ email: MARK }).split(MARK) as [string, string]
	);

	// Below 900px four columns leave the title a word per line, so the status,
	// date and action move under the title, as on the documents page.
	const WIDE = REGISTER_WIDE;
	const STATUS = `${WIDE} min-[900px]:w-48`;
	const UPDATED = `${WIDE} min-[900px]:w-36`;
	const ACTION = `${WIDE} min-[900px]:w-48`;
</script>

<Seo
	baseUrl={data.baseUrl}
	title={m.portal_access_title()}
	description={m.portal_access_title()}
	siteName={data.branding.organizationName}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	noindex
/>

<header class={PAGE_HEADER}>
	<h1 class="p-title">{m.portal_access_title()}</h1>
	{#if data.confirmed}
		<p
			role="status"
			data-testid="access-confirmed"
			class="mt-3 max-w-[62ch] p-lead font-medium text-ink"
		>
			{m.portal_access_confirmed()}
		</p>
	{/if}
	{#if hasRows && (sharedWith || data.expiresAt)}
		<p data-testid="access-lead" class={PAGE_LEAD}>
			{#if sharedWith}
				{m.portal_access_shared_with(sharedWith)}
			{/if}
			{#if data.expiresAt}
				{ends[0]}<strong class="font-medium text-ink">
					<time data-testid="access-ends" datetime={data.expiresAt.toISOString()}>
						{formatDay(data.expiresAt, data.locale)}
					</time>
				</strong>{ends[1]}
			{/if}
		</p>
	{/if}
</header>

{#if data.outstanding.length > 0}
	<!-- §9.1: one step is left, said first and where the requester looks. The
	     rule on the left is the action colour, the button's own, so the notice
	     and what it asks for read as one thing (P4). Not a `.p-card`: in dark mode
	     that class draws a full border, which would replace the rule. -->
	<section
		data-testid="grant-pending-acceptance"
		aria-labelledby="access-todo-title"
		class="mb-8 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-[var(--ui-radius)] border-l-[3px] border-action bg-warn-surface px-[22px] py-[18px]"
	>
		<div class="min-w-[min(260px,100%)] flex-1">
			<h2 id="access-todo-title" class="font-semibold text-ink">
				{data.waiting.length > 0
					? m.portal_access_todo_title({ count: data.waiting.length })
					: m.portal_access_todo_title_none()}
			</h2>
			<p class="mt-0.5 p-small text-ink-muted">
				{m.portal_access_todo_body({ count: data.outstanding.length })}
			</p>
		</div>
		<ActionLink href={agreementsHref} variant="action" data-testid="access-open-agreements">
			{m.portal_access_read_and_sign()}
		</ActionLink>
	</section>
{/if}

{#if hasRows}
	{#if data.downloadAll}
		<div class="p-noprint mb-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
			<span class="p-small text-ink-muted">
				{m.portal_access_download_all_note({ count: data.readyCount })}
			</span>
			<ActionLink
				href={localizePath('/access/documents/all', data.locale)}
				variant="outline"
				data-testid="access-download-all"
			>
				<Download size={16} aria-hidden="true" />{m.portal_access_download_all()}
			</ActionLink>
			{#if data.bundleBusy}
				<p role="status" class="w-full text-right p-small" data-testid="access-bundle-busy">
					{m.portal_access_download_all_busy()}
				</p>
			{/if}
		</div>
	{/if}

	<Register
		caption={m.portal_access_title()}
		columns={[
			{ key: 'document', label: m.portal_home_col_document() },
			{ key: 'status', label: m.portal_access_col_status(), class: STATUS },
			{ key: 'updated', label: m.portal_home_col_updated(), class: UPDATED },
			{ key: 'action', label: m.portal_home_col_action(), hidden: true, class: ACTION }
		]}
	>
		{#each data.documents as doc (doc.documentId)}
			{#snippet download(primary: boolean)}
				<!-- Drawn twice, one copy per layout; the test id goes on the wide copy
				     only, so a test id is never two elements. -->
				{#if doc.fileId}
					<ActionLink
						href={localizePath(`/access/documents/${doc.fileId}`, data.locale)}
						variant="outline"
						aria-label="{m.portal_home_download_pdf()}, {doc.title}"
						data-testid={primary ? `access-download-${doc.slug}` : undefined}
					>
						<Download size={16} aria-hidden="true" />{m.portal_home_download_pdf()}
					</ActionLink>
				{:else}
					<span class="p-small text-ink-muted">{m.documents_no_file()}</span>
				{/if}
			{/snippet}
			<tr data-testid="access-document-{doc.slug}">
				<td>
					<span class="block font-medium">{doc.title}</span>
					{#if doc.summary}<span class="block p-small text-ink-muted">{doc.summary}</span>{/if}
					<span class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 min-[900px]:hidden">
						{#if doc.fileId}<StatusPill tone="ok">{m.portal_access_status_ready()}</StatusPill>{/if}
						<span class="p-small text-ink-muted">
							{m.portal_home_col_updated()}
							<time datetime={doc.updatedAt.toISOString()}>
								{formatDay(doc.updatedAt, data.locale)}
							</time>
						</span>
					</span>
					<span class="mt-2 block min-[900px]:hidden">{@render download(false)}</span>
				</td>
				<td class={WIDE}>
					{#if doc.fileId}<StatusPill tone="ok">{m.portal_access_status_ready()}</StatusPill>{/if}
				</td>
				<td class="whitespace-nowrap text-ink-muted {WIDE}">
					<time datetime={doc.updatedAt.toISOString()}>
						{formatDay(doc.updatedAt, data.locale)}
					</time>
				</td>
				<td class="text-right whitespace-nowrap {ACTION}">{@render download(true)}</td>
			</tr>
		{/each}
		{#each heldBack as doc (doc.documentId)}
			{#snippet sign(primary: boolean)}
				<a
					href={agreementsHref}
					aria-label="{m.portal_access_read_and_sign()}, {doc.title}"
					data-testid={primary ? `access-waiting-sign-${doc.slug}` : undefined}
					class="p-link"
				>
					{m.portal_access_read_and_sign()}
				</a>
			{/snippet}
			<tr data-testid="access-{doc.waiting ? 'waiting' : 'unavailable'}-{doc.slug}">
				<td>
					<span class="block font-medium text-ink-muted">{doc.title}</span>
					{#if doc.summary}<span class="block p-small text-ink-muted">{doc.summary}</span>{/if}
					<span class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 min-[900px]:hidden">
						<StatusPill tone="neutral">
							{doc.waiting
								? m.portal_access_status_waiting()
								: m.portal_access_status_unavailable()}
						</StatusPill>
						<span class="p-small text-ink-muted">
							{m.portal_home_col_updated()}
							<time datetime={doc.updatedAt.toISOString()}>
								{formatDay(doc.updatedAt, data.locale)}
							</time>
						</span>
					</span>
					{#if doc.waiting}<span class="mt-2 block min-[900px]:hidden">
							{@render sign(false)}
						</span>{/if}
				</td>
				<td class={WIDE}>
					<StatusPill tone="neutral">
						{doc.waiting ? m.portal_access_status_waiting() : m.portal_access_status_unavailable()}
					</StatusPill>
				</td>
				<td class="whitespace-nowrap text-ink-muted {WIDE}">
					<time datetime={doc.updatedAt.toISOString()}>
						{formatDay(doc.updatedAt, data.locale)}
					</time>
				</td>
				<td class="text-right whitespace-nowrap {ACTION}">
					{#if doc.waiting}{@render sign(true)}{/if}
				</td>
			</tr>
		{/each}
	</Register>

	{#if data.unavailable.length > 0}
		<!-- Not why: that is a document taken down or an agreement with no version
		     in force, the operator's own affair. What the reader needs is that
		     nothing is asked of them, and whom to ask. -->
		<p data-testid="access-unavailable-note" class="mt-5 max-w-[70ch] p-small text-ink-muted">
			{m.portal_access_unavailable_note()}
			{#if data.branding.contactEmail}
				{contact[0]}<a href="mailto:{data.branding.contactEmail}" class="p-link">
					{data.branding.contactEmail}
				</a>{contact[1]}
			{/if}
		</p>
	{/if}

	<p data-testid="access-closing" class="mt-5 max-w-[70ch] p-small text-ink-muted">
		{identified ? m.portal_access_watermark() : m.portal_access_watermark_address()}
		{#if data.hasGatedDocuments}
			<a href={requestHref} class="p-link">{m.portal_access_request_more()}</a>
		{/if}
	</p>
{:else}
	<!-- One state for every reason there is nothing here — still under review,
	     declined, ended, or invited with nothing left — and it says none of them:
	     telling somebody on screen that a rule declined them would change the
	     access flow (spec §6.9). -->
	<section
		data-testid="access-nothing"
		aria-labelledby="access-nothing-title"
		class="p-card max-w-[640px] bg-panel p-8"
	>
		<h2 id="access-nothing-title" class="p-group">{m.portal_access_nothing_title()}</h2>
		<p data-testid="access-empty" class="mt-2 max-w-[56ch] text-ink-muted">
			{m.portal_access_nothing_body()}
		</p>
		{#if data.hasGatedDocuments}
			<p class="mt-5">
				<a href={requestHref} class="p-link">{m.portal_access_nothing_request()}</a>
			</p>
		{/if}
		{#if data.branding.contactEmail}
			<p data-testid="access-nothing-contact" class="mt-3 p-small text-ink-muted">
				{contact[0]}<a href="mailto:{data.branding.contactEmail}" class="p-link">
					{data.branding.contactEmail}
				</a>{contact[1]}
			</p>
		{/if}
	</section>
{/if}

{#if data.records.length > 0}
	<!-- §10.3: the record reaches them by mail when mail is configured, and it is
	     always here — a mailbox is not where evidence of a contract should live. -->
	<section class="mt-14" aria-labelledby="access-records-title">
		<h2 id="access-records-title" class="mb-4 p-group">{m.access_records_title()}</h2>
		<Register
			caption={m.access_records_title()}
			columns={[
				{ key: 'agreement', label: m.portal_access_records_col_agreement() },
				{ key: 'accepted', label: m.portal_access_records_col_accepted(), class: UPDATED },
				{ key: 'action', label: m.portal_home_col_action(), hidden: true }
			]}
		>
			{#each data.records as record (record.acceptanceId)}
				<tr data-testid="access-record-{record.slug}">
					<td>
						<span class="block font-medium">{record.name}</span>
						<span class="block p-small text-ink-muted">
							{m.access_record_version({ version: record.version })}
						</span>
						<span class="block p-small text-ink-muted min-[900px]:hidden">
							{m.access_record_accepted_at({
								acceptedAt: formatDay(record.acceptedAt, data.locale)
							})}
						</span>
					</td>
					<td class="whitespace-nowrap text-ink-muted {UPDATED}">
						<time datetime={record.acceptedAt.toISOString()}>
							{formatDay(record.acceptedAt, data.locale)}
						</time>
					</td>
					<td class="text-right whitespace-nowrap">
						<a
							href={localizePath(`/access/records/${record.acceptanceId}`, data.locale)}
							data-testid="access-record-download-{record.slug}"
							aria-label="{m.access_record_link()}, {record.name}"
							class="p-link"
						>
							{m.access_record_link()}
						</a>
					</td>
				</tr>
			{/each}
		</Register>
	</section>
{/if}
