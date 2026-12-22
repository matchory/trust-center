<script lang="ts">
	import { enhance } from '$app/forms';
	import { answerContentState, answerShownIn } from '#lib/admin/answers.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { stateParts } from '#lib/answers/state-parts.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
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
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { ANSWER_TIERS, DEFAULT_REVIEW_INTERVAL_DAYS } from '#lib/content-types.ts';
	import { endonym, languageName, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { PORTAL_CACHE_SECONDS } from '#lib/portal/cache.ts';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'answer-form';
	let dirty = $state(false);

	const answer = $derived(data.answer);

	const translationFor = (locale: string) =>
		answer.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.question, translation?.answer];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const categoryOf = (id: string) => data.categories.find((category) => category.id === id);
	const categoryName = (id: string) => {
		const category = categoryOf(id);
		return category
			? (nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug)
			: null;
	};

	const shownIn = $derived(
		answerShownIn(
			answer.translations.map((translation) => translation.locale),
			data.locales,
			data.defaultLocale
		)
	);
	const categoryNamed = $derived(
		Object.keys(categoryOf(answer.categoryId)?.names ?? {}).length > 0
	);
	const contentState = $derived(
		answerContentState({
			published: answer.published,
			tier: answer.tier,
			shownIn,
			categoryNamed
		})
	);

	// The tier picked but not yet saved, so the save button names what saving
	// does: a published answer moved to the public tier comes onto the FAQ page.
	// Forgotten whenever the form is clean again, after a save or a discard.
	let pickedTier = $state<string | null>(null);
	$effect(() => {
		if (!dirty) pickedTier = null;
	});

	const languages = (locales: readonly string[]) =>
		new Intl.ListFormat(data.locale, { type: 'conjunction' }).format(
			locales.map((locale) => languageName(locale, data.locale))
		);

	// Each sentence holds for the state it is shown in (`listPublicAnswers`): the
	// FAQ page lists published public answers, under a named category, in the
	// languages they are written in, or in every one when written in the default.
	const sentence = $derived.by(() => {
		const language = languageName(data.defaultLocale, data.locale);
		const tier = tierLabel(answer.tier, 'list');
		if (answer.tier !== 'public') {
			return answer.published
				? m.admin_answer_restricted({ tier })
				: m.admin_answer_unpublished_restricted({ tier });
		}
		if (!categoryNamed) {
			return answer.published
				? m.admin_answer_not_shown_category()
				: m.admin_answer_unpublished_category();
		}
		if (!answer.published) {
			if (shownIn.length === 0) return m.admin_answer_unpublished_untranslated({ language });
			if (shownIn.length < data.locales.length) {
				return m.admin_answer_unpublished_partly({ languages: languages(shownIn), language });
			}
			return m.admin_answer_unpublished();
		}
		if (shownIn.length === 0) return m.admin_answer_not_shown({ language });
		if (shownIn.length < data.locales.length) {
			return m.admin_answer_partly_shown({ languages: languages(shownIn), language });
		}
		return m.admin_answer_live({ seconds: PORTAL_CACHE_SECONDS });
	});

	// What the chip would read with the tier as picked: only a save to an
	// answer the FAQ page shows goes live there.
	const saveLabel = $derived(
		answerContentState({
			published: answer.published,
			tier: (pickedTier ?? answer.tier) as typeof answer.tier,
			shownIn,
			categoryNamed
		}) === 'published'
			? m.admin_save_and_publish_live()
			: m.admin_save()
	);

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
		...Object.fromEntries(
			data.locales.flatMap((locale) => [
				[`question.${locale}`, `${m.admin_question()} (${endonym(locale)})`],
				[`answer.${locale}`, `${m.admin_answer()} (${endonym(locale)})`]
			])
		)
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

	// A question is one line of text however it wraps: Enter saves nothing and
	// adds no line break the portal would not show.
	const noNewline = (event: KeyboardEvent) => {
		if (event.key === 'Enter') event.preventDefault();
	};
</script>

<!-- A claim made in the person's name: a disclosure that states it, with the
     confirming submit inside, so it is confirmed with or without JavaScript.
     Held, as a plain disabled button, while the form has unsaved changes. -->
{#snippet claim(item: {
	testId: string;
	action: string;
	label: string;
	sentence: string;
	confirm: string;
	approved?: string;
	disabled: boolean;
})}
	{#if item.disabled}
		<Button data-testid={item.testId} class="justify-self-start" disabled>{item.label}</Button>
	{:else}
		<details class="group grid gap-2">
			<summary
				data-testid={item.testId}
				class="inline-flex min-h-9 cursor-pointer list-none items-center rounded-lg border border-line-strong bg-panel px-3.5 py-1 text-base font-medium text-ink hover:bg-panel-muted [&::-webkit-details-marker]:hidden"
			>
				{item.label}
			</summary>
			<form
				method="POST"
				action={item.action}
				use:enhance={guardSubmit}
				class="mt-2 grid gap-2 rounded-lg border border-line bg-panel-muted p-3"
			>
				<input type="hidden" name="expectedUpdatedAt" value={version} />
				{#if item.approved !== undefined}
					<input type="hidden" name="approved" value={item.approved} />
				{/if}
				<p>{item.sentence}</p>
				<Button variant="primary" class="justify-self-start" data-testid="{item.testId}-confirm">
					{item.confirm}
				</Button>
			</form>
		</details>
	{/if}
{/snippet}

<!-- Any of the editor's forms refused because the record changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
<StaleNotice {form} />

<EditorShell
	title={data.breadcrumb}
	state={contentState}
	meta={categoryName(answer.categoryId)}
	portalHref={contentState === 'published' && shownIn.includes(data.locale)
		? data.portalPath
		: null}
	{formId}
	{fieldLabels}
	{saveLabel}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={version} />

			<LocaleTabs
				locales={data.locales}
				initial={data.locale}
				refused={form}
				completeness={completenessFor}
			>
				{#snippet children(locale)}
					{@const failed = form?.locale === locale}
					<div class="grid gap-3">
						<Field
							label={m.admin_question()}
							error={failed
								? textError(form, 'question', { max: TRANSLATION_MAX, required: true })
								: null}
						>
							<FieldControl>
								{#snippet children(describedBy)}
									<!-- A question runs longer than a title: it wraps rather than scroll
									     out of sight, and stays one paragraph, as the portal shows it. -->
									<textarea
										data-testid="translation-question-{locale}"
										name="question.{locale}"
										value={translationFor(locale)?.question ?? ''}
										maxlength={TRANSLATION_MAX}
										aria-describedby={describedBy}
										placeholder={m.admin_placeholder_question()}
										rows={1}
										onkeydown={noNewline}
										class="field-sizing-content w-full resize-none rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl text-ink placeholder:text-ink-faint hover:border-line focus:border-line-strong"
									></textarea>
								{/snippet}
							</FieldControl>
						</Field>

						<Field
							label={m.admin_answer()}
							error={failed
								? textError(form, 'answer', { max: TRANSLATION_MAX, required: true })
								: null}
						>
							<Textarea
								data-testid="translation-answer-{locale}"
								name="answer.{locale}"
								rows={8}
								maxlength={TRANSLATION_MAX}
								value={translationFor(locale)?.answer ?? ''}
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
				<!-- A citation fails one way from the console: its target was deleted
				     after the page loaded. -->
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
		</form>
	{/snippet}

	{#snippet rail()}
		<PublishPanel
			{sentence}
			publishing={!answer.published}
			disabled={dirty}
			expectedUpdatedAt={version}
		/>

		<!-- Outside the form element, which cannot hold the rail's own forms; each
		     input joins it by its `form` attribute. -->
		<Panel title={m.admin_rail_classification()}>
			<div class="grid gap-4">
				<!-- The one way this field fails: the category was deleted after the
				     page loaded, and the operation names the field (`foreignKeyFields`). -->
				<Field
					label={m.admin_category()}
					error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
				>
					<Select data-testid="answer-category" name="categoryId" form={formId} class="w-full">
						{#each data.categories as category (category.id)}
							<option value={category.id} selected={category.id === answer.categoryId}>
								{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
							</option>
						{/each}
					</Select>
				</Field>

				<!-- A select, not a segmented control: three labels this long wrap one in
				     the rail and on a phone. -->
				<Field label={m.admin_tier()}>
					<Select
						data-testid="answer-tier"
						name="tier"
						form={formId}
						class="w-full"
						onchange={(event) => (pickedTier = (event.currentTarget as HTMLSelectElement).value)}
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

		<!-- The person's own judgement, each its own action with its own
		     confirmation: never folded into the save, whose bar says nothing of a
		     claim made in their name. Both are about the text as saved, so both
		     wait while the form holds changes. -->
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

		<HistoryPanel
			entries={data.history}
			allHref={data.staff.role === 'admin'
				? `${localizePath('/admin/audit', data.locale)}?subjectType=answer&subjectId=${answer.id}`
				: null}
			locale={data.locale}
		/>

		<DeletePanel label={m.admin_delete()} confirmText={deleteText} />
	{/snippet}
</EditorShell>
