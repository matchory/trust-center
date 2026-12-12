<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import SlugField from '#lib/components/admin/SlugField.svelte';
	import { enhance } from '$app/forms';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import { ANSWER_TIERS, DEFAULT_REVIEW_INTERVAL_DAYS } from '#lib/content-types.ts';
	import { formatDay } from '#lib/format.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.answer.translations.find((translation) => translation.locale === locale) ?? null;

	const state = $derived(data.answer.state);
	const stateParts = $derived.by(() => {
		const reviewed = data.answer.reviewedAt
			? { date: formatDay(data.answer.reviewedAt, data.locale) }
			: null;
		return [
			state.offered > 0
				? m.admin_answer_state_accepted({ accepted: state.accepted, offered: state.offered })
				: m.admin_answer_state_not_offered(),
			reviewed === null
				? m.admin_answer_state_never_reviewed()
				: state.freshness === 'fresh'
					? m.admin_answer_state_fresh(reviewed)
					: state.freshness === 'due'
						? m.admin_answer_state_due(reviewed)
						: m.admin_answer_state_stale(reviewed),
			m.admin_answer_state_cites({ count: state.references }),
			...(state.detail === 'thin' ? [m.admin_answer_state_thin()] : []),
			...(state.detail === 'long' ? [m.admin_answer_state_long()] : [])
		];
	});

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.question, translation?.answer];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};
</script>

<PageHeader title={data.breadcrumb} />

<!-- Either form refused because the record changed since this page loaded:
     a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<div class="mb-8">
	<DescriptionList>
		<dt>{m.admin_status()}</dt>
		<dd>
			<Badge data-testid="answer-published-badge">
				{data.answer.published ? m.admin_content_state_published() : m.admin_content_state_draft()}
			</Badge>
		</dd>
		<dt>{m.admin_answer_state()}</dt>
		<dd data-testid="answer-state">{stateParts.join(' · ')}</dd>
	</DescriptionList>
</div>

<!-- Both change what the answer may be used for, so a page loaded before a
     newer edit is refused rather than overwriting it. -->
<div class="mb-8 grid max-w-lg gap-3">
	<form method="POST" action="?/markReviewed" use:enhance={guardSubmit}>
		<input type="hidden" name="expectedUpdatedAt" value={data.answer.updatedAt.toISOString()} />
		<Button data-testid="answer-mark-reviewed">{m.admin_answer_mark_reviewed()}</Button>
	</form>

	<form method="POST" action="?/setAutoSend" use:enhance={guardSubmit} class="grid gap-2">
		<input type="hidden" name="expectedUpdatedAt" value={data.answer.updatedAt.toISOString()} />
		<input type="hidden" name="approved" value={String(data.answer.autoSendApprovedAt === null)} />
		<Button
			data-testid="answer-auto-send"
			class="justify-self-start"
			disabled={data.answer.autoSendApprovedAt === null && !data.answer.published}
		>
			{data.answer.autoSendApprovedAt === null
				? m.admin_answer_auto_send_approve()
				: m.admin_answer_auto_send_revoke()}
		</Button>
		<p class="text-sm text-ink-muted" data-testid="answer-auto-send-note">
			{#if data.answer.autoSendApprovedAt === null}
				{#if !data.answer.published}{m.admin_answer_auto_send_unpublished()}{/if}
			{:else if state.autoSend}
				{m.admin_answer_auto_send_counting()}
			{:else}
				{m.admin_answer_auto_send_not_counting()}
			{/if}
		</p>
		{#if form?.field === 'approved'}
			<p role="alert" class="text-sm text-danger">{m.admin_error_auto_send_unpublished()}</p>
		{/if}
	</form>
</div>

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid max-w-lg gap-3">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.answer.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-3">
			<SlugField value={data.answer.slug} {form} />

			<!-- The one way this field fails: the category was deleted after the page
			     loaded, and the operation names the field (`foreignKeyFields`). -->
			<Field
				label={m.admin_category()}
				error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
			>
				<Select data-testid="answer-category" name="categoryId" required>
					{#each data.categories as category (category.id)}
						<option value={category.id} selected={category.id === data.answer.categoryId}>
							{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
						</option>
					{/each}
				</Select>
			</Field>

			<label class="flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="published"
					data-testid="answer-published"
					checked={data.answer.published}
				/>
				{m.admin_published()}
			</label>

			<Field label={m.admin_tier()}>
				<Select data-testid="answer-tier" name="tier">
					{#each ANSWER_TIERS as tier (tier)}
						<option value={tier} selected={tier === data.answer.tier}>
							{tierLabel(tier, 'list')}
						</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_position()}>
				<Input name="position" type="number" value={data.answer.position} />
			</Field>

			<Field
				label={m.admin_answer_owner()}
				error={form?.field === 'ownerStaffId' ? m.admin_error_missing_owner() : null}
			>
				<Select data-testid="answer-owner" name="ownerStaffId">
					<option value="" selected={data.answer.ownerStaffId === null}>
						{m.admin_answer_no_owner()}
					</option>
					{#each data.owners as owner (owner.id)}
						<option value={owner.id} selected={owner.id === data.answer.ownerStaffId}>
							{owner.name}
						</option>
					{/each}
				</Select>
			</Field>

			<Field
				label={m.admin_answer_review_interval()}
				hint={m.admin_answer_review_interval_hint({ days: DEFAULT_REVIEW_INTERVAL_DAYS })}
				error={form?.field === 'reviewIntervalDays' ? m.admin_error_review_interval() : null}
			>
				<Input
					data-testid="answer-review-interval"
					name="reviewIntervalDays"
					type="number"
					min="1"
					max="1095"
					placeholder={String(DEFAULT_REVIEW_INTERVAL_DAYS)}
					value={data.answer.reviewIntervalDays ?? ''}
				/>
			</Field>

			<Button variant="primary" data-testid="answer-save-meta" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.answer.updatedAt.toISOString()} />
	<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
		{#snippet children(locale)}
			<Panel>
				<div class="grid gap-3">
					<Field label={m.admin_question()}>
						<Input
							data-testid="translation-question-{locale}"
							name="question.{locale}"
							value={translationFor(locale)?.question ?? ''}
						/>
					</Field>

					<Field label={m.admin_answer()}>
						<Textarea
							data-testid="translation-answer-{locale}"
							name="answer.{locale}"
							rows={5}
							value={translationFor(locale)?.answer ?? ''}
						/>
					</Field>

					{#if (form?.field === 'question' || form?.field === 'answer') && form?.locale === locale}
						<p class="text-sm text-danger">{m.admin_error_required()}</p>
					{/if}
				</div>
			</Panel>
		{/snippet}
	</LocaleTabs>

	<Button variant="primary" data-testid="translation-save" class="mt-3">
		{m.admin_save()}
	</Button>
</form>

<form method="POST" action="?/remove" use:enhance={guardSubmit} class="mt-10">
	<Button
		variant="danger"
		data-testid="answer-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
