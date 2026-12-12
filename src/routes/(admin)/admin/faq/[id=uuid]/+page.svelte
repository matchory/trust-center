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
	import { ANSWER_TIERS, DEFAULT_REVIEW_INTERVAL_DAYS, FRAMEWORKS } from '#lib/content-types.ts';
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

	const FRAMEWORK_NAMES = { 'caiq-v4': 'CAIQ v4', hecvat: 'HECVAT' } as const;
	const referenceGroups = $derived([
		{ kind: 'control', label: m.admin_answer_reference_controls() },
		{ kind: 'document', label: m.admin_answer_reference_documents() },
		{ kind: 'certification', label: m.admin_answer_reference_certifications() }
	] as const);
	const isCited = (kind: string, id: string) =>
		data.answer.references.some((item) => item.kind === kind && item.targetId === id);
	// The saved mappings, then two blank rows to add to; blank rows are no mapping.
	const frameworkRows = $derived([
		...data.answer.frameworkRefs,
		{ framework: FRAMEWORKS[0], ref: '' },
		{ framework: FRAMEWORKS[0], ref: '' }
	]);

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

<section class="mb-8 max-w-lg" data-testid="answer-variants">
	<h2 class="mb-2 text-sm font-semibold">{m.admin_answer_variants()}</h2>
	<Panel>
		<div class="grid gap-3">
			{#if data.answer.variants.length === 0}
				<p class="text-sm text-ink-muted">{m.admin_answer_variants_empty()}</p>
			{/if}
			{#each data.answer.variants as variant (variant.id)}
				<form
					method="POST"
					action="?/deleteVariant"
					use:enhance={guardSubmit}
					class="flex items-center gap-2"
				>
					<input type="hidden" name="variantId" value={variant.id} />
					<Badge>{variant.locale}</Badge>
					<span class="flex-1 text-sm" data-testid="answer-variant-{variant.id}">
						{variant.question}
					</span>
					<Button variant="danger" data-testid="answer-variant-delete-{variant.id}">
						{m.admin_delete()}
					</Button>
				</form>
			{/each}

			<form method="POST" action="?/addVariant" use:enhance={guardSubmit} class="grid gap-2">
				<Field
					label={m.admin_question()}
					error={form?.field === 'question' ? m.admin_error_variant() : null}
				>
					<div class="flex gap-2">
						<Select name="locale" data-testid="answer-variant-locale">
							{#each data.locales as locale (locale)}
								<option value={locale} selected={locale === data.locale}>{locale}</option>
							{/each}
						</Select>
						<Input
							name="question"
							maxlength={500}
							required
							class="flex-1"
							data-testid="answer-variant-question"
						/>
					</div>
				</Field>
				<Button class="justify-self-start" data-testid="answer-variant-add">
					{m.admin_answer_variant_add()}
				</Button>
			</form>
		</div>
	</Panel>
</section>

<form
	method="POST"
	action="?/saveReferences"
	use:enhance={guardSubmit}
	class="mb-8 grid max-w-lg gap-3"
>
	<input type="hidden" name="expectedUpdatedAt" value={data.answer.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-3">
			<!-- One way this fails: a target deleted after the page loaded, which the
			     operation names as `references`. -->
			<Field
				label={m.admin_answer_references()}
				error={form?.field === 'references' ? m.admin_error_missing_reference() : null}
			>
				<Select name="reference" multiple size={8} data-testid="answer-references">
					{#each referenceGroups as group (group.kind)}
						<optgroup label={group.label}>
							{#each data.referenceChoices[group.kind] as choice (choice.id)}
								<option value="{group.kind}:{choice.id}" selected={isCited(group.kind, choice.id)}>
									{nameOf(choice.names, data.locale, data.defaultLocale) ?? choice.slug}
								</option>
							{/each}
						</optgroup>
					{/each}
				</Select>
			</Field>
			<Button variant="primary" data-testid="answer-save-references" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form
	method="POST"
	action="?/saveFrameworkRefs"
	use:enhance={guardSubmit}
	class="mb-8 grid max-w-lg gap-3"
>
	<input type="hidden" name="expectedUpdatedAt" value={data.answer.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-3">
			<Field
				label={m.admin_answer_framework_refs()}
				hint={m.admin_answer_framework_refs_hint()}
				error={form?.field === 'refs' ? m.admin_error_framework_refs() : null}
			>
				<div class="grid gap-2">
					{#each frameworkRows as row, index (index)}
						<div class="flex gap-2">
							<Select name="framework" aria-label={m.admin_framework()}>
								{#each FRAMEWORKS as framework (framework)}
									<option value={framework} selected={framework === row.framework}>
										{FRAMEWORK_NAMES[framework]}
									</option>
								{/each}
							</Select>
							<Input
								name="ref"
								value={row.ref}
								placeholder="EKM-01"
								data-testid="answer-framework-ref-{index}"
							/>
						</div>
					{/each}
				</div>
			</Field>
			<Button variant="primary" data-testid="answer-save-framework-refs" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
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
