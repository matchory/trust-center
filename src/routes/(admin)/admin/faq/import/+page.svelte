<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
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

	// What the last submit said, so choosing the file again is the only retyping.
	const values = $derived(form?.values);
	const result = $derived(form && 'result' in form ? form : null);

	const errors: Record<string, () => string> = {
		column: () => m.admin_import_error_column(),
		skip: () => m.admin_import_error_skip({ max: data.skipMax }),
		type: () => m.admin_import_error_type(),
		unreadable: () => m.admin_import_error_unreadable(),
		encoding: () => m.admin_import_error_encoding(),
		unpacked: () => m.admin_import_error_unpacked({ max: data.unpackedMaxMb }),
		sheet: () => m.admin_import_error_sheet(),
		'no-rows': () => m.admin_import_error_no_rows(),
		'too-many-rows': () => m.admin_import_error_too_many({ max: data.maxRows }),
		'too-long': () =>
			m.admin_import_error_too_long({ questionMax: data.questionMax, answerMax: data.answerMax }),
		nul: () => m.admin_import_error_nul()
	};
	// A field's refusal: a code the page words itself, or the server's own text
	// for an upload it refused (too large, no file).
	const errorFor = (field: string) =>
		form && 'field' in form && form.field === field
			? (errors[form.message ?? '']?.() ?? form.message ?? m.admin_import_error_file())
			: null;
	// A select's value the operation refused: a locale disabled since the page
	// loaded, or a value no option offers.
	const refusedChoice = (field: string) =>
		form && 'field' in form && form.field === field ? m.admin_error_choose_listed() : null;
</script>

<PageHeader title={m.admin_import_title()} />

<!-- A plain multipart POST: a file does not go through `use:enhance`, and the
     result is the page the action answers with. -->
<form
	method="POST"
	enctype="multipart/form-data"
	class="mb-8 grid max-w-lg gap-4 rounded-md border border-line bg-panel p-4"
	data-testid="import-form"
>
	<p class="text-sm text-ink-muted">{m.admin_import_intro()}</p>

	<Field
		label={m.admin_import_file()}
		hint={m.admin_import_file_hint({ mb: data.maxMb })}
		error={errorFor('file') ?? errorFor('rows')}
		errorTestId="import-file-error"
	>
		<input
			type="file"
			name="file"
			accept=".xlsx,.csv"
			required
			class="text-sm"
			data-testid="import-file"
		/>
	</Field>

	<Field
		label={m.admin_import_sheet()}
		hint={m.admin_import_sheet_hint()}
		error={errorFor('sheet')}
	>
		<Input name="sheet" value={values?.sheet ?? ''} data-testid="import-sheet" />
	</Field>

	<div class="grid grid-cols-3 gap-4">
		<Field
			label={m.admin_import_question_column()}
			hint={m.admin_import_column_hint()}
			error={errorFor('questionColumn')}
		>
			<Input
				name="questionColumn"
				value={values?.questionColumn ?? 'A'}
				required
				data-testid="import-question-column"
			/>
		</Field>
		<Field label={m.admin_import_answer_column()} error={errorFor('answerColumn')}>
			<Input
				name="answerColumn"
				value={values?.answerColumn ?? 'B'}
				required
				data-testid="import-answer-column"
			/>
		</Field>
		<Field
			label={m.admin_import_skip()}
			hint={m.admin_import_skip_hint()}
			error={errorFor('skipRows')}
		>
			<Input
				name="skipRows"
				inputmode="numeric"
				value={values?.skipRows ?? '1'}
				required
				data-testid="import-skip"
			/>
		</Field>
	</div>

	<Field label={m.admin_import_locale()} error={refusedChoice('locale')}>
		<Select name="locale" data-testid="import-locale">
			{#each data.locales as locale (locale)}
				<option value={locale} selected={locale === (values?.locale ?? data.defaultLocale)}>
					{endonym(locale)}
				</option>
			{/each}
		</Select>
	</Field>

	<Field
		label={m.admin_category()}
		error={errorFor('categoryId') ? m.admin_error_missing_category() : null}
	>
		<Select name="categoryId" required data-testid="import-category">
			{#each data.categories as category (category.id)}
				<option value={category.id} selected={category.id === values?.categoryId}>
					{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
				</option>
			{/each}
		</Select>
	</Field>

	<Field label={m.admin_tier()} error={refusedChoice('tier')}>
		<Select name="tier" data-testid="import-tier">
			{#each ANSWER_TIERS as tier (tier)}
				<option value={tier} selected={tier === (values?.tier ?? 'request')}>
					{tierLabel(tier, 'list')}
				</option>
			{/each}
		</Select>
	</Field>

	<label class="grid gap-1">
		<span class="flex items-center gap-2 text-sm font-medium">
			<input
				type="checkbox"
				name="dryRun"
				checked={values?.dryRun ?? true}
				data-testid="import-dry-run"
			/>
			{m.admin_import_dry_run()}
		</span>
		<span class="text-sm text-ink-muted">{m.admin_import_dry_run_hint()}</span>
	</label>

	<Button variant="primary" data-testid="import-submit" class="justify-self-start">
		{m.admin_import_run()}
	</Button>
</form>

{#if result?.result}
	{@const counts = result.result}
	<section class="max-w-lg" data-testid="import-result">
		<h2 class="mb-2 text-sm font-semibold">{m.admin_import_result_title()}</h2>
		<Panel>
			<ul class="grid gap-1.5 text-sm">
				<li data-testid="import-created">
					{result.dryRun
						? m.admin_import_would_create({ count: counts.created })
						: m.admin_import_created({ count: counts.created })}
				</li>
				<li data-testid="import-duplicate">
					{m.admin_import_duplicate({ count: counts.duplicate })}
				</li>
				<li data-testid="import-conflict">{m.admin_import_conflict({ count: counts.conflict })}</li>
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
								{m.admin_import_conflict_row({ row: conflict.row, slug: conflict.slug })}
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
				{#if result.dryRun}
					{m.admin_import_dry_note()}
				{:else}
					{m.admin_import_done_note()}
				{/if}
			</p>
		</Panel>
	</section>
{/if}
