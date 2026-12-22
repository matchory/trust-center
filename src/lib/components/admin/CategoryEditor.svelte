<script lang="ts">
	import { enhance } from '$app/forms';
	import type { Snippet } from 'svelte';
	import { textError } from '#lib/admin/form-failures.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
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
	import { endonym, languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The small editor of a category or group (spec "Delivery" 3): its names,
	 * and a description where the type has one, in one save; what it holds; its
	 * history; and its delete, which says what is lost or what blocks it.
	 */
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
		historyHref,
		deletable,
		deleteSentence,
		deleteConfirm,
		blockedSentence,
		refusedSentence,
		extra = null,
		fieldLabels = {}
	}: {
		title: string;
		item: {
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
		/** What it holds, in words, under the title. */
		meta: string;
		history: { id: string; at: Date; action: string; sentence: string }[];
		historyHref: string | null;
		/** Whether anything still blocks the delete; when it does, the rail says what. */
		deletable: boolean;
		/** What deleting removes, said beside the button. */
		deleteSentence: string;
		/** The confirmation's question, naming what is deleted. */
		deleteConfirm: string;
		/** Why it cannot be deleted, with the counts that block it. */
		blockedSentence: string;
		/**
		 * Said when the delete was refused because something arrived since the
		 * page loaded: the counts on the page are from before it.
		 */
		refusedSentence: string;
		/** More of the writing area, joined to the form by its id (a document group's agreement). */
		extra?: Snippet<[string]> | null;
		fieldLabels?: Record<string, string>;
	} = $props();

	let formId = $derived(`${testId}-form`);
	let dirty = $state(false);

	const completenessFor = (code: string) => ({
		missing: item.names[code] ? 0 : 1,
		total: 1
	});

	let labels = $derived({
		...Object.fromEntries(
			locales.flatMap((code) => [
				[`name.${code}`, `${m.admin_name()} (${endonym(code)})`],
				[`description.${code}`, `${m.admin_description()} (${endonym(code)})`]
			])
		),
		...fieldLabels
	});

	// The operation refuses a delete once something arrived since the page
	// loaded, which the counts on the page cannot know.
	let refused = $derived(form?.field === 'id' && form?.message === 'precondition');
</script>

<StaleNotice {form} />

<EditorShell
	{title}
	{meta}
	portalHref={null}
	{formId}
	fieldLabels={labels}
	saveLabel={m.admin_save()}
	bind:dirty
>
	{#snippet main()}
		<form id={formId} method="POST" action="?/save" use:enhance={guardSubmit} class="grid gap-6">
			<!-- The version this page loaded: saving over a newer one is refused
			     rather than silently overwriting it (operations spec §Operations). -->
			<input type="hidden" name="expectedUpdatedAt" value={item.updatedAt.toISOString()} />

			<LocaleTabs {locales} initial={locale} refused={form} completeness={completenessFor}>
				{#snippet children(code)}
					<div class="grid gap-3">
						<Field
							label={m.admin_name()}
							errorTestId="error-{testId}-name"
							error={form?.field === 'name' && (form?.locale ?? defaultLocale) === code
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

			{#if extra}{@render extra(formId)}{/if}
		</form>
	{/snippet}

	{#snippet rail()}
		<HistoryPanel entries={history} allHref={historyHref} {locale} />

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
