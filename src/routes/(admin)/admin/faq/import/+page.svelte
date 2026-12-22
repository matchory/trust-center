<script lang="ts">
	import { enhance } from '$app/forms';
	import { tick } from 'svelte';
	import { nameOf } from '#lib/admin/names.ts';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import FieldControl from '#lib/components/ui/FieldControl.svelte';
	import FileDropzone from '#lib/components/ui/FileDropzone.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { ANSWER_TIERS } from '#lib/content-types.ts';
	import { endonym, localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { tierLabel } from '#lib/portal/words.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let formElement = $state<HTMLFormElement>();

	const outline = $derived(form && 'outline' in form ? form.outline : undefined);
	const values = $derived(form && 'values' in form ? form.values : undefined);
	const outcome = $derived(
		form?.result && form.sample && form.rowCount !== undefined
			? {
					result: form.result,
					sample: form.sample,
					rowCount: form.rowCount,
					dryRun: form.dryRun === true,
					unconfirmed: form.unconfirmed === true,
					previewed: form.previewed ?? '',
					names: (form.conflictNames ?? {}) as Record<string, string>
				}
			: null
	);
	const imported = $derived(outcome !== null && !outcome.dryRun);

	const errors: Record<string, () => string> = {
		column: () => m.admin_import_error_column(),
		skip: () => m.admin_import_error_skip({ max: data.skipMax }),
		type: () => m.admin_import_error_type(),
		'no-file': () => m.admin_import_error_file(),
		'too-large': () => m.admin_agreement_import_too_large({ mb: data.maxMb }),
		unreadable: () => m.admin_import_error_unreadable(),
		encoding: () => m.admin_import_error_encoding(),
		unpacked: () => m.admin_import_error_unpacked({ max: data.unpackedMaxMb }),
		'no-rows': () => m.admin_import_error_no_rows(),
		'too-many-rows': () => m.admin_import_error_too_many({ max: data.maxRows }),
		'too-long': () =>
			m.admin_import_error_too_long({ questionMax: data.questionMax, answerMax: data.answerMax }),
		nul: () => m.admin_import_error_nul()
	};
	const errorFor = (field: string) =>
		form && 'field' in form && form.field === field
			? (errors[form.message ?? '']?.() ?? m.admin_import_error_file())
			: null;
	const refusedChoice = (field: string) =>
		form && 'field' in form && form.field === field ? m.admin_error_choose_listed() : null;

	async function refresh() {
		await tick();
		const preview = formElement?.querySelector<HTMLButtonElement>('[data-preview]');
		if (formElement && preview) formElement.requestSubmit(preview);
	}

	const COLUMNS = [
		{
			name: 'questionColumn',
			testId: 'import-question-column',
			label: m.admin_import_question_column
		},
		{ name: 'answerColumn', testId: 'import-answer-column', label: m.admin_import_answer_column }
	] as const;

	const columnLabel = (column: { letter: string; sample: string }) =>
		column.sample ? m.admin_import_column_option(column) : column.letter;
</script>

<PageHeader title={m.admin_import_title()} description={m.admin_import_intro()} />

{#if data.categories.length === 0}
	<EmptyState
		data-testid="import-no-categories"
		title={m.admin_faq_no_categories_title()}
		message={m.admin_import_no_categories()}
	>
		<Button variant="primary" href={localizePath('/admin/faq/categories', data.locale)}>
			{m.admin_faq_empty_categories_action()}
		</Button>
	</EmptyState>
{:else}
	<!-- No reset: the import sends the file chosen for the preview. -->
	<form
		bind:this={formElement}
		method="POST"
		action="?/preview"
		enctype="multipart/form-data"
		class="grid max-w-3xl gap-6"
		data-testid="import-form"
		use:enhance={guarded(
			() =>
				async ({ update }) =>
					update({ reset: false })
		)}
	>
		<!-- Enter presses the form's first submit button: it must be the preview, never the import. -->
		<button type="submit" formaction="?/preview" hidden tabindex="-1" aria-hidden="true"></button>
		{#if outcome && !imported}
			<input type="hidden" name="_previewed" value={outcome.previewed} />
		{/if}
		<Panel title={m.admin_import_step_file()}>
			<Field
				label={m.admin_import_file()}
				hint={m.admin_import_file_hint({ mb: data.maxMb })}
				error={errorFor('file') ?? errorFor('rows')}
				errorTestId="import-file-error"
			>
				<FileDropzone>
					<span>{m.admin_import_drop()}</span>
					<FieldControl>
						{#snippet children(describedBy)}
							<input
								type="file"
								name="file"
								accept=".xlsx,.csv"
								required
								aria-describedby={describedBy}
								class="w-full min-w-0 text-sm"
								data-testid="import-file"
								onchange={refresh}
							/>
						{/snippet}
					</FieldControl>
				</FileDropzone>
			</Field>
		</Panel>

		{#if outline && values}
			<input type="hidden" name="_outlineOf" value={form && 'file' in form ? form.file : ''} />
			<Panel title={m.admin_import_step_columns()}>
				<div class="grid gap-4">
					{#if outline.sheets.length > 1}
						<Field label={m.admin_import_sheet()}>
							<Select name="sheet" data-testid="import-sheet" onchange={refresh} class="w-full">
								{#each outline.sheets as sheet (sheet)}
									<option value={sheet} selected={sheet === outline.sheet}>{sheet}</option>
								{/each}
							</Select>
						</Field>
					{:else if outline.sheet}
						<input type="hidden" name="sheet" value={outline.sheet} />
					{/if}

					<div class="grid gap-4 sm:grid-cols-2">
						{#each COLUMNS as column (column.name)}
							<Field label={column.label()} error={errorFor(column.name)}>
								<Select
									name={column.name}
									data-testid={column.testId}
									onchange={refresh}
									class="w-full"
								>
									{#each outline.columns as option (option.letter)}
										<option value={option.letter} selected={option.letter === values[column.name]}>
											{columnLabel(option)}
										</option>
									{/each}
								</Select>
							</Field>
						{/each}
					</div>

					<Field
						label={m.admin_import_skip()}
						hint={m.admin_import_skip_hint()}
						error={errorFor('skipRows')}
					>
						<Input
							name="skipRows"
							type="number"
							inputmode="numeric"
							min="0"
							max={data.skipMax}
							value={values.skipRows}
							required
							class="w-32"
							data-testid="import-skip"
							onchange={refresh}
						/>
					</Field>

					{#if outcome}
						<div class="grid gap-2" data-testid="import-sample">
							<p class="text-sm text-ink-muted">
								{outcome.sample.length === outcome.rowCount
									? m.admin_import_sample_all({ count: outcome.rowCount })
									: m.admin_import_sample({
											shown: outcome.sample.length,
											count: outcome.rowCount
										})}
							</p>
							<div class="overflow-x-auto rounded-lg border border-line">
								<table class="w-full text-left text-sm">
									<thead class="bg-panel-muted text-ink-muted">
										<tr>
											<th class="px-3 py-2 font-medium">{m.admin_import_sample_row()}</th>
											<th class="px-3 py-2 font-medium">{m.admin_question()}</th>
											<th class="px-3 py-2 font-medium">{m.admin_answer()}</th>
										</tr>
									</thead>
									<tbody class="divide-y divide-line">
										{#each outcome.sample as row (row.row)}
											<tr class="align-top">
												<td class="px-3 py-2 text-ink-muted tabular">{row.row}</td>
												<td class="px-3 py-2">{row.question}</td>
												<td class="line-clamp-3 px-3 py-2">{row.answer}</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						</div>
					{/if}
				</div>
			</Panel>

			<Panel title={m.admin_import_step_target()}>
				<div class="grid gap-4">
					<div class="grid gap-4 sm:grid-cols-2">
						<Field label={m.admin_import_locale()} error={refusedChoice('locale')}>
							<Select name="locale" data-testid="import-locale" onchange={refresh} class="w-full">
								{#each data.locales as locale (locale)}
									<option value={locale} selected={locale === (values.locale || data.locale)}>
										{endonym(locale)}
									</option>
								{/each}
							</Select>
						</Field>

						<Field
							label={m.admin_category()}
							error={errorFor('categoryId') ? m.admin_error_missing_category() : null}
						>
							<Select
								name="categoryId"
								required
								data-testid="import-category"
								onchange={refresh}
								class="w-full"
							>
								{#each data.categories as category (category.id)}
									<option value={category.id} selected={category.id === values.categoryId}>
										{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
									</option>
								{/each}
							</Select>
						</Field>
					</div>

					<Field label={m.admin_tier()} error={refusedChoice('tier')} announce>
						<Select data-testid="import-tier" name="tier" class="w-full" onchange={refresh}>
							{#each ANSWER_TIERS as tier (tier)}
								<option value={tier} selected={tier === (values.tier || 'request')}>
									{tierLabel(tier, 'list')}
								</option>
							{/each}
						</Select>
					</Field>
				</div>
			</Panel>
		{/if}

		{#if outcome?.unconfirmed}
			<p role="alert" class="text-sm text-warn" data-testid="import-unconfirmed">
				{m.admin_import_unconfirmed()}
			</p>
		{/if}

		{#if outcome}
			{@const counts = outcome.result}
			<section data-testid="import-result" aria-live="polite">
				<Panel title={imported ? m.admin_import_result_title() : m.admin_import_preview_title()}>
					<ul class="grid gap-1.5 text-sm">
						<li data-testid="import-created">
							{imported
								? m.admin_import_created({ count: counts.created })
								: m.admin_import_would_create({ count: counts.created })}
						</li>
						<li data-testid="import-duplicate">
							{m.admin_import_duplicate({ count: counts.duplicate })}
						</li>
						<li data-testid="import-conflict">
							{m.admin_import_conflict({ count: counts.conflict })}
						</li>
						<li data-testid="import-empty">{m.admin_import_empty({ count: counts.empty })}</li>
					</ul>
					{#if counts.conflicts.length > 0}
						<ul class="mt-3 grid gap-1 text-sm" data-testid="import-conflicts">
							{#each counts.conflicts as conflict (conflict.row)}
								<li>
									<a
										href={localizePath(`/admin/faq/${conflict.answerId}`, data.locale)}
										class="underline underline-offset-4"
										data-testid="import-conflict-{conflict.row}"
									>
										{m.admin_import_conflict_row({
											row: conflict.row,
											name: outcome.names[conflict.answerId] ?? conflict.slug
										})}
									</a>
								</li>
							{/each}
						</ul>
						{#if counts.conflict > counts.conflicts.length}
							<p class="mt-1 text-sm text-ink-muted">
								{m.admin_import_conflicts_cut({ count: counts.conflicts.length })}
							</p>
						{/if}
					{/if}
					<p class="mt-3 text-sm text-ink-muted">
						{imported ? m.admin_import_done_note() : m.admin_import_dry_note()}
					</p>
				</Panel>
			</section>
		{/if}

		<p class="text-sm text-ink-muted" aria-live="polite" data-testid="import-refreshing">
			{submitGuard.busy && submitGuard.pressed?.getAttribute('formaction') === '?/preview'
				? m.admin_import_refreshing()
				: ''}
		</p>

		<div class="flex flex-wrap items-center gap-3">
			{#if outcome && !imported}
				<Button
					variant="primary"
					formaction="?/import"
					disabled={outcome.result.created === 0}
					data-testid="import-submit"
				>
					{m.admin_import_confirm({ count: outcome.result.created })}
				</Button>
			{/if}
			{#if imported}
				<Button variant="primary" href={localizePath('/admin/faq', data.locale)}>
					{m.admin_import_to_list()}
				</Button>
			{/if}
			<Button
				data-preview
				variant={outcome ? 'ghost' : 'primary'}
				formaction="?/preview"
				data-testid="import-preview"
			>
				{outcome ? m.admin_import_preview_again() : m.admin_import_preview()}
			</Button>
		</div>
		{#if outcome && !imported}
			<noscript>
				<p class="text-sm text-ink-muted">{m.admin_import_no_js_hint()}</p>
			</noscript>
		{/if}
	</form>
{/if}
