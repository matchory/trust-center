<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { ANSWER_TIERS } from '#lib/content-types.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'answer-form';
	let dirty = $state(false);

	// The default locale always: the slug is made from its question.
	const locales = $derived([...new Set([data.defaultLocale, data.formLocale])]);

	const fieldLabels = $derived({
		categoryId: m.admin_category(),
		tier: m.admin_tier(),
		...translatedLabels(locales, { question: m.admin_question(), answer: m.admin_answer() })
	});

	const failedIn = (locale: string) => (form?.locale ?? data.defaultLocale) === locale;
</script>

{#if data.categories.length === 0}
	<PageHeader title={m.admin_new_answer_title()} />
	<EmptyState
		data-testid="answer-no-categories"
		title={m.admin_faq_no_categories_title()}
		message={m.admin_faq_no_categories_message()}
	>
		<Button variant="primary" href={localizePath('/admin/faq/categories', data.locale)}>
			{m.admin_faq_empty_categories_action()}
		</Button>
	</EmptyState>
{:else}
	<EditorShell
		title={m.admin_new_answer_title()}
		state="draft"
		meta={null}
		portalHref={null}
		{formId}
		{fieldLabels}
		saveLabel={m.admin_create()}
		bind:dirty
	>
		{#snippet main()}
			{#each locales as locale, index (locale)}
				{@const suffix = locale === data.defaultLocale ? '' : '-gap'}
				{@const many = locales.length > 1}
				<div class="grid gap-3">
					<Field
						label={many ? `${m.admin_question()} (${endonym(locale)})` : m.admin_question()}
						hint={many ? undefined : m.admin_create_locale_hint({ language: endonym(locale) })}
						error={failedIn(locale)
							? (textError(form, 'question', { max: TRANSLATION_MAX, required: true }) ??
								(locale === data.defaultLocale
									? slugError(form, m.admin_error_slug_from_name())
									: null))
							: null}
					>
						<Textarea
							heading
							{@attach index === 0 && ((node) => node.focus())}
							data-testid="answer-question{suffix}"
							name="question.{locale}"
							value={locale === data.formLocale ? data.question : ''}
							required
							maxlength={TRANSLATION_MAX}
							placeholder={index === 0 ? m.admin_placeholder_new_question() : undefined}
						/>
					</Field>

					<Field
						label={many ? `${m.admin_answer()} (${endonym(locale)})` : m.admin_answer()}
						error={failedIn(locale)
							? textError(form, 'answer', { max: TRANSLATION_MAX, required: true })
							: null}
					>
						<Textarea
							data-testid="answer-answer{suffix}"
							name="answer.{locale}"
							rows={8}
							maxlength={TRANSLATION_MAX}
							required
						/>
					</Field>
				</div>
			{/each}
		{/snippet}

		{#snippet rail()}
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
							required
							class="w-full"
						>
							{#each data.categories as category (category.id)}
								<option value={category.id}>
									{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
								</option>
							{/each}
						</Select>
					</Field>

					<Field label={m.admin_tier()}>
						<Select data-testid="answer-tier" name="tier" form={formId} class="w-full">
							{#each ANSWER_TIERS as tier (tier)}
								<option value={tier} selected={tier === 'request'}>
									{tierLabel(tier, 'list')}
								</option>
							{/each}
						</Select>
					</Field>
				</div>
			</Panel>
		{/snippet}
	</EditorShell>
{/if}
