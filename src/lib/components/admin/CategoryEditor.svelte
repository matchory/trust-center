<script lang="ts">
	import type { Snippet } from 'svelte';
	import { textError } from '#lib/admin/form-failures.ts';
	import { completeness, removalOf, translatedLabels } from '#lib/admin/translated.ts';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import DeletePanel from '#lib/components/admin/editor/DeletePanel.svelte';
	import EditorShell from '#lib/components/admin/editor/EditorShell.svelte';
	import HistoryPanel from '#lib/components/admin/editor/HistoryPanel.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import { languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		title,
		item,
		locale,
		locales,
		defaultLocale,
		form,
		testId,
		description = false,
		meta,
		history,
		subjectType,
		deletable,
		deleteSentence,
		deleteConfirm,
		blockedSentence,
		refusedSentence,
		extra = null,
		fieldLabels = {},
		keepLocale,
		keptNameSentence = m.admin_category_default_name_kept()
	}: {
		title: string;
		item: {
			id: string;
			updatedAt: Date;
			names: Record<string, string>;
			descriptions: Record<string, string>;
		};
		locale: string;
		locales: readonly string[];
		defaultLocale: string;
		form: { field?: string; locale?: string; message?: string } | null | undefined;
		testId: string;
		description?: boolean;
		meta: string;
		history: { id: string; at: Date; action: string; sentence: string }[];
		subjectType: string;
		deletable: boolean;
		deleteSentence: string;
		deleteConfirm: string;
		blockedSentence: string;
		refusedSentence: string;
		extra?: Snippet | null;
		fieldLabels?: Record<string, string>;
		/** A locale whose name the type cannot be without. */
		keepLocale?: string;
		keptNameSentence?: string;
	} = $props();

	let dirty = $state(false);

	let labels = $derived({
		...translatedLabels(locales, { name: m.admin_name(), description: m.admin_description() }),
		...fieldLabels
	});

	let refused = $derived(form?.field === 'id' && form?.message === 'precondition');
</script>

<StaleNotice {form} />

<EditorShell
	{title}
	{meta}
	portalHref={null}
	formId="{testId}-form"
	removeTranslation
	action="?/save"
	version={item.updatedAt}
	fieldLabels={labels}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<LocaleTabs
			{locales}
			initial={locale}
			refused={form}
			removal={removalOf(`${testId}-form`, title, keepLocale)}
			completeness={(code) => completeness({ name: item.names[code] }, ['name'])}
		>
			{#snippet children(code)}
				<div class="grid gap-3">
					<Field
						label={m.admin_name()}
						errorTestId="error-{testId}-name"
						error={form?.field === 'locale' && code === defaultLocale
							? keptNameSentence
							: form?.field === 'name' && (form?.locale ?? defaultLocale) === code
								? form?.message
									? textError(form, 'name', { max: TRANSLATION_MAX, required: true })
									: m.admin_category_name_required({ language: languageName(code, locale) })
								: null}
					>
						<Input
							data-testid="{testId}-name-{code}"
							name="name.{code}"
							maxlength={TRANSLATION_MAX}
							value={item.names[code] ?? ''}
						/>
					</Field>
					{#if description}
						<Field
							label={m.admin_description()}
							errorTestId="error-{testId}-description"
							error={form?.locale === code
								? textError(form, 'description', { max: TRANSLATION_MAX, required: false })
								: null}
						>
							<Textarea
								data-testid="{testId}-description-{code}"
								name="description.{code}"
								rows={3}
								maxlength={TRANSLATION_MAX}
								value={item.descriptions[code] ?? ''}
							/>
						</Field>
					{/if}
				</div>
			{/snippet}
		</LocaleTabs>

		{@render extra?.()}
	{/snippet}

	{#snippet rail()}
		<HistoryPanel entries={history} subject={{ type: subjectType, id: item.id }} />

		<Panel title={m.admin_delete()}>
			<div class="grid gap-3 text-sm" data-testid="{testId}-delete-panel">
				{#if refused}
					<p role="alert" data-testid="{testId}-delete-refused" class="text-danger">
						{refusedSentence}
					</p>
				{:else if deletable}
					<p data-testid="{testId}-delete-sentence">{deleteSentence}</p>
					<DeletePanel label={m.admin_delete()} confirmText={deleteConfirm} />
				{:else}
					<p data-testid="{testId}-delete-blocked">{blockedSentence}</p>
				{/if}
			</div>
		</Panel>
	{/snippet}
</EditorShell>
