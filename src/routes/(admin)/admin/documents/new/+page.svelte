<script lang="ts">
	import { slugError, textError } from '#lib/admin/form-failures.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { translatedLabels } from '#lib/admin/translated.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import SegmentedChoice from '#lib/components/admin/editor/SegmentedChoice.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { DOCUMENT_TIERS } from '#lib/content-types.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formId = 'document-form';
	let dirty = $state(false);

	const fieldLabels = $derived({
		categoryId: m.admin_category(),
		tier: m.admin_tier(),
		...translatedLabels([data.defaultLocale], {
			title: m.admin_title(),
			summary: m.admin_summary()
		})
	});

	const titleError = $derived(
		textError(form, 'title', { max: TRANSLATION_MAX, required: true }) ??
			slugError(form, m.admin_error_slug_from_name())
	);
</script>

{#if data.categories.length === 0}
	<PageHeader title={m.admin_new_document_title()} />
	<EmptyState
		data-testid="document-no-category"
		title={m.admin_documents_no_category_title()}
		message={m.admin_documents_no_category_message()}
	>
		<Button
			variant="primary"
			href={localizePath('/admin/documents/categories', data.locale)}
			data-testid="document-no-category-action"
		>
			{m.admin_documents_no_category_action()}
		</Button>
	</EmptyState>
{:else}
	<EditorShell
		title={m.admin_new_document_title()}
		state="draft"
		meta={null}
		portalHref={null}
		{formId}
		{fieldLabels}
		saveLabel={m.admin_create()}
		bind:dirty
	>
		{#snippet main()}
			<div class="grid gap-3">
				<Field
					label={m.admin_title()}
					hint={m.admin_create_locale_hint({ language: endonym(data.defaultLocale) })}
					error={titleError}
				>
					<Input
						heading
						invalid={titleError !== null}
						{@attach (node) => node.focus()}
						data-testid="document-title"
						name="title.{data.defaultLocale}"
						required
						maxlength={TRANSLATION_MAX}
					/>
				</Field>

				<Field
					label={m.admin_summary()}
					error={textError(form, 'summary', { max: TRANSLATION_MAX, required: false })}
				>
					<Textarea
						data-testid="document-summary"
						name="summary.{data.defaultLocale}"
						rows={3}
						maxlength={TRANSLATION_MAX}
					/>
				</Field>
			</div>
		{/snippet}

		{#snippet rail()}
			<Panel title={m.admin_rail_publishing()}>
				<p class="text-sm">{m.admin_document_create_note()}</p>
			</Panel>

			<Panel title={m.admin_rail_classification()}>
				<div class="grid gap-4">
					<Field
						label={m.admin_category()}
						error={form?.field === 'categoryId' ? m.admin_error_missing_category() : null}
					>
						<Select data-testid="document-category" name="categoryId" form={formId} required>
							{#each data.categories as category (category.id)}
								<option value={category.id}>
									{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
								</option>
							{/each}
						</Select>
					</Field>

					<SegmentedChoice
						legend={m.admin_tier()}
						name="tier"
						options={DOCUMENT_TIERS.map((tier) => ({
							value: tier,
							label: tierLabel(tier, 'list')
						}))}
						value="public"
						{formId}
						testIdPrefix="document-tier"
					/>
				</div>
			</Panel>
		{/snippet}
	</EditorShell>
{/if}
