<script lang="ts">
	import { mailFailure, mailName } from '#lib/admin/mail.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { reviewPart } from '#lib/answers/state-parts.ts';
	import DataTable from '#lib/components/admin/DataTable.svelte';
	import ValidityBadge from '#lib/components/admin/ValidityBadge.svelte';
	import Badge from '#lib/components/ui/Badge.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import { EXPIRING_SOON_DAYS, formatDay } from '#lib/format.ts';
	import { languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData, PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Row = PageData['items'][number];

	type ReviewRow = PageData['reviews'][number];

	const nameFor = (row: Pick<Row, 'names' | 'slug'>) =>
		nameOf(row.names, data.locale, data.defaultLocale) ?? row.slug;

	const kindOf = (row: Row) =>
		row.file
			? m.admin_attention_document({ language: languageName(row.file.locale, data.locale) })
			: m.admin_attention_certification();

	const columns = $derived([
		{ key: 'name', header: m.admin_name(), sortValue: nameFor },
		{ key: 'validUntil', header: m.admin_valid_until(), sortValue: byEnd },
		{
			key: 'owner',
			header: m.admin_owner(),
			sortValue: (row: Row) => row.owner?.name ?? ''
		}
	]);

	const REVIEW_KIND = {
		certification: m.admin_attention_certification,
		document: m.admin_attention_document_plain,
		control: m.admin_attention_control,
		subprocessor: m.admin_attention_subprocessor
	};

	const reviewColumns = $derived([
		{ key: 'name', header: m.admin_name(), sortValue: nameFor },
		{
			key: 'review',
			header: m.admin_attention_review(),
			sortValue: (row: ReviewRow) => row.dueAt.getTime()
		},
		{
			key: 'owner',
			header: m.admin_owner(),
			sortValue: (row: ReviewRow) => row.owner?.name ?? ''
		}
	]);

	type MailRow = PageData['mail'][number];

	const mailColumns = $derived([
		{ key: 'mail', header: m.admin_attention_mail_column() },
		{ key: 'state', header: m.admin_attention_mail_state() },
		{
			key: 'queued',
			header: m.admin_attention_mail_queued(),
			sortValue: (row: MailRow) => row.queuedAt.getTime()
		}
	]);

	type RecordRow = PageData['records'][number];

	const recordColumns = $derived([
		{
			key: 'agreement',
			header: m.admin_attention_records_agreement(),
			sortValue: (row: RecordRow) => row.agreement
		},
		{
			key: 'accepted',
			header: m.admin_attention_records_accepted(),
			sortValue: (row: RecordRow) => row.acceptedAt.getTime()
		}
	]);

	function byEnd(row: Row) {
		return row.validUntil.getTime();
	}
</script>

<PageHeader title={m.admin_attention()} />

{#if form?.resent}
	<p role="status" data-testid="mail-resent" class="mt-6 text-sm">
		{m.admin_attention_mail_resent()}
	</p>
{/if}

{#if data.mail.length > 0}
	<section class="mt-6" data-testid="attention-mail">
		<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_mail_title()}</h2>
		<p class="mb-3 text-sm text-ink-muted">{m.admin_attention_mail_hint()}</p>
		<DataTable
			rows={data.mail}
			columns={mailColumns}
			testIdPrefix="attention-mail"
			searchText={(row) => [mailName(row.template), row.to].join(' ')}
			actions={(row) =>
				row.resendable
					? [
							{
								label: m.admin_attention_mail_resend(),
								testId: `mail-resend-${row.id}`,
								context: row.to,
								action: '?/resend',
								fields: { id: row.id }
							}
						]
					: []}
		>
			{#snippet cell(row, key)}
				{#if key === 'mail'}
					<span class="font-medium">{mailName(row.template)}</span>
					<span class="block text-sm wrap-anywhere text-ink-muted">
						{row.to || m.admin_attention_mail_erased()}
					</span>
				{:else if key === 'state'}
					<Badge tone={row.state === 'failed' ? 'danger' : 'warn'}>
						{row.state === 'failed'
							? m.admin_attention_mail_failed()
							: m.admin_attention_mail_retrying()}
					</Badge>
					<span class="block text-sm text-ink-muted">
						{mailFailure(row.reason)}
						{#if row.codes}<span class="whitespace-nowrap">({row.codes})</span>{/if}
					</span>
				{:else if key === 'queued'}
					<span class="tabular whitespace-nowrap">{formatDay(row.queuedAt, data.locale)}</span>
				{/if}
			{/snippet}
		</DataTable>
	</section>
{/if}

{#if data.records.length > 0}
	<section class="mt-6" data-testid="attention-records">
		<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_records_title()}</h2>
		<p class="mb-3 text-sm text-ink-muted">{m.admin_attention_records_hint()}</p>
		<DataTable
			rows={data.records}
			columns={recordColumns}
			testIdPrefix="attention-record"
			searchText={(row) => [row.agreement, row.email].join(' ')}
		>
			{#snippet cell(row, key)}
				{#if key === 'agreement'}
					<span class="font-medium">{row.agreement}</span>
					<span class="block text-sm wrap-anywhere text-ink-muted">
						{m.access_record_version({ version: row.version })}, {row.email}
					</span>
				{:else if key === 'accepted'}
					<span class="tabular whitespace-nowrap">{formatDay(row.acceptedAt, data.locale)}</span>
				{/if}
			{/snippet}
		</DataTable>
	</section>
{/if}

<section class="mt-6" data-testid="attention-expiring">
	<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_expiring_title()}</h2>
	<p class="mb-3 text-sm text-ink-muted">
		{m.admin_attention_expiring_hint({ days: EXPIRING_SOON_DAYS })}
	</p>
	{#if data.items.length === 0}
		<Panel>
			<EmptyState
				data-testid="attention-expiring-empty"
				title={m.admin_attention_expiring_empty_title()}
				message={m.admin_attention_expiring_empty({ days: EXPIRING_SOON_DAYS })}
			/>
		</Panel>
	{:else}
		<DataTable
			rows={data.items}
			{columns}
			testIdPrefix="attention-expiring"
			searchText={(row) => [nameFor(row), row.slug, row.owner?.name ?? ''].join(' ')}
		>
			{#snippet cell(row, key)}
				{#if key === 'name'}
					<a
						href={localizePath(row.path, data.locale)}
						class="font-medium underline underline-offset-4"
					>
						{nameFor(row)}
					</a>
					<span class="block text-sm text-ink-muted">{kindOf(row)}</span>
				{:else if key === 'validUntil'}
					<span class="flex flex-wrap items-center gap-2">
						<span class="tabular">{formatDay(row.validUntil, data.locale)}</span>
						<ValidityBadge validity={row.validity} />
					</span>
				{:else if key === 'owner'}
					{row.owner?.name ?? m.admin_no_owner()}
				{/if}
			{/snippet}
		</DataTable>
	{/if}
</section>

<section class="mt-8" data-testid="attention-reviews">
	<h2 class="mb-1 text-sm font-semibold">{m.admin_attention_reviews_title()}</h2>
	<p class="mb-3 text-sm text-ink-muted">
		{m.admin_attention_reviews_hint()}
		<a href={localizePath('/admin/faq/attention', data.locale)} class="text-accent underline">
			{m.admin_attention_reviews_answers()}
		</a>
	</p>
	{#if data.reviews.length === 0}
		<Panel>
			<EmptyState
				data-testid="attention-reviews-empty"
				title={m.admin_attention_reviews_empty_title()}
				message={m.admin_attention_reviews_empty()}
			/>
		</Panel>
	{:else}
		<DataTable
			rows={data.reviews}
			columns={reviewColumns}
			testIdPrefix="attention-review"
			searchText={(row) => [nameFor(row), row.slug, row.owner?.name ?? ''].join(' ')}
		>
			{#snippet cell(row, key)}
				{#if key === 'name'}
					<a
						href={localizePath(row.path, data.locale)}
						class="font-medium underline underline-offset-4"
					>
						{nameFor(row)}
					</a>
					<span class="block text-sm text-ink-muted">{REVIEW_KIND[row.subjectType]()}</span>
				{:else if key === 'review'}
					<Badge tone={row.freshness === 'stale' ? 'danger' : 'warn'}>
						{reviewPart(row.freshness, row.reviewedAt, data.locale)}
					</Badge>
				{:else if key === 'owner'}
					{row.owner?.name ?? m.admin_no_owner()}
				{/if}
			{/snippet}
		</DataTable>
	{/if}
</section>
