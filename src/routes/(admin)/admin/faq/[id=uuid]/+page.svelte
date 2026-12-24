<script lang="ts">
	import { answerContentState } from '#lib/admin/answers.ts';
	import { translationError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { filledLocales, readableSentence } from '#lib/admin/publishing.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import { stateParts } from '#lib/answers/state-parts.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import AddressPanel from '#lib/components/admin/editor/AddressPanel.svelte';
	import AnswerVariants from '#lib/components/admin/editor/AnswerVariants.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import FrameworkRefs from '#lib/components/admin/editor/FrameworkRefs.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import PublishPanel from '#lib/components/admin/editor/PublishPanel.svelte';
	import ReferencePicker from '#lib/components/admin/editor/ReferencePicker.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import {
		ANSWER_TIERS,
		DEFAULT_REVIEW_INTERVAL_DAYS,
		type AnswerTier
	} from '#lib/content-types.ts';
	import { readableIn } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'answer-form';
	let dirty = $state(false);

	const answer = $derived(data.answer);

	const translationFor = (locale: string) =>
		answer.translations.find((translation) => translation.locale === locale) ?? null;

	const categoryOf = (id: string) => data.categories.find((category) => category.id === id);
	const categoryName = (id: string) => {
		const category = categoryOf(id);
		return category
			? (nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug)
			: null;
	};

	const categoryNamed = (id: string) => Object.keys(categoryOf(id)?.names ?? {}).length > 0;
	const savedLocales = $derived(answer.translations.map((translation) => translation.locale));
	const shownIn = $derived(readableIn(savedLocales, data.locales, data.defaultLocale));
	const contentState = $derived(
		answerContentState({
			published: answer.published,
			tier: answer.tier,
			shownIn,
			categoryNamed: categoryNamed(answer.categoryId)
		})
	);

	let picked = $state<{ tier?: AnswerTier; categoryId?: string }>({});
	let typed = $state<Record<string, Record<string, string>>>({});
	$effect(() => {
		if (dirty) return;
		picked = {};
		typed = {};
	});
	const liveAfterSave = $derived(
		answerContentState({
			published: answer.published,
			tier: picked.tier ?? answer.tier,
			shownIn: readableIn(
				[...savedLocales, ...filledLocales(typed, ['question', 'answer'])],
				data.locales,
				data.defaultLocale
			),
			categoryNamed: categoryNamed(picked.categoryId ?? answer.categoryId)
		}) === 'published'
	);
	const type = (locale: string, field: 'question' | 'answer', value: string) => {
		typed[locale] = { ...typed[locale], [field]: value };
	};

	const sentence = $derived.by(() => {
		if (answer.tier !== 'public') {
			const tier = tierLabel(answer.tier, 'list');
			if (answer.published) {
				return data.showsRestrictedAnswers
					? m.admin_answer_restricted_shown({ tier })
					: m.admin_answer_restricted({ tier });
			}
			return m.admin_answer_unpublished_restricted({ tier });
		}
		if (!categoryNamed(answer.categoryId)) {
			return answer.published
				? m.admin_answer_not_shown_category()
				: m.admin_answer_unpublished_category();
		}
		return readableSentence(
			shownIn,
			data,
			answer.published
				? {
						none: m.admin_answer_not_shown,
						some: m.admin_answer_partly_shown,
						all: m.admin_answer_live
					}
				: {
						none: m.admin_answer_unpublished_untranslated,
						some: m.admin_answer_unpublished_partly,
						all: m.admin_answer_unpublished
					}
		);
	});

	const fieldLabels = $derived({
		slug: m.admin_slug(),
		categoryId: m.admin_category(),
		tier: m.admin_tier(),
		ownerStaffId: m.admin_answer_owner(),
		reviewIntervalDays: m.admin_answer_review_interval(),
		reference: m.admin_answer_references(),
		framework: m.admin_answer_framework_refs(),
		ref: m.admin_answer_framework_refs(),
		variant_remove: m.admin_answer_variants(),
		variantLocale: m.admin_answer_variants(),
		variantQuestion: m.admin_answer_variants(),
		...translatedLabels(data.locales, { question: m.admin_question(), answer: m.admin_answer() })
	});

	const references = $derived(answer.references.map((item) => `${item.kind}:${item.targetId}`));

	const parts = $derived(stateParts(answer.state, answer.reviewedAt, data.locale));
	const approved = $derived(answer.autoSendApprovedAt !== null);
	const autoSendNote = $derived(
		!approved
			? answer.published
				? null
				: m.admin_answer_auto_send_unpublished()
			: answer.state.autoSend
				? m.admin_answer_auto_send_counting()
				: answer.published && answer.state.changedSinceReview
					? m.admin_answer_auto_send_changed()
					: m.admin_answer_auto_send_not_counting()
	);

	const deleteText = $derived(
		(contentState === 'published'
			? m.admin_answer_delete_confirm_live
			: m.admin_answer_delete_confirm)({ name: data.breadcrumb })
	);

	const version = $derived(answer.updatedAt.toISOString());
</script>

{#snippet claim(item: {
	testId: string;
	action: string;
	label: string;
	sentence: string;
	confirm: string;
	approved?: string;
	disabled: boolean;
})}
	<ConfirmAction
		action={item.action}
		label={item.label}
		sentence={item.sentence}
		confirmLabel={item.confirm}
		testId={item.testId}
		tone="neutral"
		disabled={item.disabled}
	>
		{#snippet fields()}
			<input type="hidden" name="expectedUpdatedAt" value={version} />
			{#if item.approved !== undefined}
				<input type="hidden" name="approved" value={item.approved} />
			{/if}
		{/snippet}
	</ConfirmAction>
{/snippet}

<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={categoryName(answer.categoryId)}
	portalHref={contentState === 'published' && shownIn.includes(data.locale)
		? data.portalPath
		: null}
	{formId}
	removeTranslation
	action="?/save"
	version={answer.updatedAt}
	{fieldLabels}
	saveLabel={liveAfterSave ? m.admin_save_and_publish_live() : m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<LocaleTabs
			locales={data.locales}
			initial={data.locale}
			refused={form}
			removal={removalOf(formId, data.breadcrumb)}
			completeness={(locale) => completeness(translationFor(locale), ['question', 'answer'])}
		>
			{#snippet children(locale)}
				<div class="grid gap-3">
					<Field label={m.admin_question()} error={translationError(form, 'question', locale)}>
						<Textarea
							heading
							data-testid="translation-question-{locale}"
							name="question.{locale}"
							maxlength={TRANSLATION_MAX}
							value={translationFor(locale)?.question ?? ''}
							placeholder={m.admin_placeholder_question()}
							oninput={(event) => type(locale, 'question', event.currentTarget.value)}
						/>
					</Field>

					<Field label={m.admin_answer()} error={translationError(form, 'answer', locale)}>
						<Textarea
							data-testid="translation-answer-{locale}"
							name="answer.{locale}"
							rows={8}
							maxlength={TRANSLATION_MAX}
							value={translationFor(locale)?.answer ?? ''}
							oninput={(event) => type(locale, 'answer', event.currentTarget.value)}
						/>
					</Field>
				</div>
			{/snippet}
		</LocaleTabs>

		<Panel title={m.admin_answer_references()}>
			<ReferencePicker
				options={data.referenceChoices}
				selected={references}
				max={data.referencesMax}
			/>
			{#if form?.field === 'references'}
				<p class="mt-3 text-sm text-danger" role="alert">{m.admin_error_missing_reference()}</p>
			{/if}
		</Panel>

		<Panel title={m.admin_answer_framework_refs()}>
			<div class="grid gap-3" data-testid="answer-framework-refs">
				<p class="text-sm text-ink-muted">{m.admin_answer_framework_refs_hint()}</p>
				<FrameworkRefs refs={answer.frameworkRefs} max={data.frameworkRefsMax} />
				{#if form?.field === 'refs'}
					<p class="text-sm text-danger" role="alert">{m.admin_error_framework_refs()}</p>
				{/if}
			</div>
		</Panel>

		<Panel title={m.admin_answer_variants()}>
			<div class="grid gap-3" data-testid="answer-variants">
				<p class="text-sm text-ink-muted">{m.admin_answer_variants_hint()}</p>
				<AnswerVariants
					variants={answer.variants}
					locales={data.locales}
					locale={data.locale}
					max={data.variantQuestionMax}
					cap={data.variantsMax}
				/>
				{#if form?.field === 'variantQuestion'}
					<p class="text-sm text-danger" role="alert" data-testid="answer-variant-error">
						{m.admin_error_variant({ max: data.variantQuestionMax })}
					</p>
				{/if}
			</div>
		</Panel>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!answer.published}
			disabled={dirty}
			expectedUpdatedAt={version}
		/>

		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<Field
					label={m.admin_category()}
					error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
				>
					<Select
						data-testid="answer-category"
						name="categoryId"
						form={formId}
						class="w-full"
						onchange={(event) => (picked.categoryId = event.currentTarget.value)}
					>
						{#each data.categories as category (category.id)}
							<option value={category.id} selected={category.id === answer.categoryId}>
								{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
							</option>
						{/each}
					</Select>
				</Field>

				<Field label={m.admin_tier()}>
					<Select
						data-testid="answer-tier"
						name="tier"
						form={formId}
						class="w-full"
						onchange={(event) => (picked.tier = event.currentTarget.value as AnswerTier)}
					>
						{#each ANSWER_TIERS as tier (tier)}
							<option value={tier} selected={tier === answer.tier}>
								{tierLabel(tier, 'list')}
							</option>
						{/each}
					</Select>
				</Field>

				<Field
					label={m.admin_answer_owner()}
					error={form?.field === 'ownerStaffId' ? m.admin_error_missing_owner() : null}
				>
					<Select data-testid="answer-owner" name="ownerStaffId" form={formId} class="w-full">
						<option value="" selected={answer.ownerStaffId === null}>
							{m.admin_answer_no_owner()}
						</option>
						{#each data.owners as owner (owner.id)}
							<option value={owner.id} selected={owner.id === answer.ownerStaffId}>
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
						form={formId}
						type="number"
						inputmode="numeric"
						min="1"
						max="1095"
						placeholder={String(DEFAULT_REVIEW_INTERVAL_DAYS)}
						value={answer.reviewIntervalDays ?? ''}
						class="w-32"
					/>
				</Field>
			</div>
		</Panel>

		<Panel title={m.admin_answer_review_title()}>
			<div class="grid gap-3 text-sm" data-testid="answer-state">
				<ul class="grid gap-1">
					{#each parts as part (part)}
						<li>{part}</li>
					{/each}
				</ul>

				{@render claim({
					testId: 'answer-mark-reviewed',
					action: '?/markReviewed',
					label: m.admin_answer_mark_reviewed(),
					sentence: m.admin_answer_mark_reviewed_confirm(),
					confirm: m.admin_answer_mark_reviewed_yes(),
					disabled: dirty
				})}

				<div class="grid gap-2">
					{@render claim({
						testId: 'answer-auto-send',
						action: '?/setAutoSend',
						label: approved
							? m.admin_answer_auto_send_revoke()
							: m.admin_answer_auto_send_approve(),
						sentence: approved
							? m.admin_answer_auto_send_revoke_confirm()
							: m.admin_answer_auto_send_approve_confirm(),
						confirm: approved
							? m.admin_answer_auto_send_revoke_yes()
							: m.admin_answer_auto_send_approve_yes(),
						approved: String(!approved),
						disabled: dirty || (!approved && !answer.published)
					})}
					{#if autoSendNote}
						<p class="text-ink-muted" data-testid="answer-auto-send-note">{autoSendNote}</p>
					{/if}
					{#if form?.field === 'approved'}
						<p role="alert" class="text-danger">{m.admin_error_auto_send_unpublished()}</p>
					{/if}
				</div>
				{#if dirty}
					<p class="text-ink-muted">{m.admin_answer_review_save_first()}</p>
				{/if}
			</div>
		</Panel>

		<AddressPanel
			url={data.address}
			value={answer.slug}
			{form}
			published={answer.published}
			{formId}
		/>

		<HistoryPanel entries={data.history} subject={{ type: 'answer', id: answer.id }} />

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
