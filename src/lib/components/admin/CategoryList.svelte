<script lang="ts">
	import { enhance } from '$app/forms';
	import { namesApart } from '#lib/admin/names.ts';
	import { textError } from '#lib/admin/form-failures.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { TRANSLATION_MAX } from '#lib/bounds.ts';
	import OrderedTable from '#lib/components/admin/OrderedTable.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { languageList, languageName, localizePath } from '#lib/i18n/locale.ts';
	import type { ListPath } from '#lib/page-path.ts';
	import { m } from '#lib/paraglide/messages.js';

	type Row = { id: string; slug: string; names: Record<string, string>; held: number };

	let {
		title,
		path,
		rows,
		locale,
		locales,
		defaultLocale,
		creating,
		form,
		testId,
		createTitle,
		placeholder,
		description = false,
		held,
		empty,
		unnamed = null
	}: {
		title: string;
		path: ListPath;
		rows: readonly Row[];
		locale: string;
		locales: readonly string[];
		defaultLocale: string;
		creating: boolean;
		form:
			| { field?: string; locale?: string; message?: string; values?: Record<string, string> }
			| null
			| undefined;
		testId: string;
		createTitle: string;
		placeholder: string;
		description?: boolean;
		held: (count: number) => string;
		empty: { testId: string; title: string; message: string; action: string };
		unnamed?: string | null;
	} = $props();

	let newHref = $derived(`${localizePath(path, locale)}?new`);
	// A `slug` failure is about the name that the address is made from.
	let nameError = $derived(form?.field === 'name' || form?.field === 'slug');
	let refusedLocale = $derived(
		form?.locale ??
			[defaultLocale, ...locales].find((code) => form?.values?.[`name.${code}`]?.trim()) ??
			defaultLocale
	);
	let refusedName = $derived.by(() => {
		if (form?.field === 'name' && form.message)
			return textError(form, 'name', { max: TRANSLATION_MAX, required: true });
		const language = languageName(refusedLocale, locale);
		if (form?.message === 'duplicate') return m.admin_category_name_retry();
		return form?.field === 'slug' && form.values?.[`name.${refusedLocale}`]?.trim()
			? m.admin_category_name_latin({ language })
			: m.admin_category_name_required({ language });
	});
	// Without JavaScript a refused create answers at an address with no `?new`.
	let open = $derived(creating || nameError || form?.field === 'description');
	let refused = $derived(form?.field === 'ids' && form?.message === 'precondition');
	let sections = $derived([{ id: testId, title: '', rows }]);

	let shownNames = $derived(namesApart(rows, locale, defaultLocale));
	const nameOfRow = (row: Row) => shownNames[row.id]!;
</script>

{#snippet nameCell(row: Row)}
	<span class="grid gap-0.5" data-testid="{testId}-row-{row.slug}">
		<a
			href={localizePath(`${path}/${row.id}`, locale)}
			class="font-medium underline underline-offset-4"
		>
			{nameOfRow(row)}
		</a>
		{#if unnamed && Object.keys(row.names).length === 0}
			<span data-testid="{testId}-unnamed-{row.slug}" class="text-sm text-warn">{unnamed}</span>
		{/if}
	</span>
{/snippet}

{#snippet heldCell(row: Row)}
	<span class="text-ink-muted tabular" data-testid="{testId}-held-{row.slug}">
		{held(row.held)}
	</span>
{/snippet}

{#snippet missingCell(row: Row)}
	{@const missing = locales.filter((code) => !row.names[code])}
	{#if missing.length > 0 && missing.length < locales.length}
		<span class="text-sm text-ink-muted">
			{m.admin_category_name_missing({
				languages: languageList(missing, locale)
			})}
		</span>
	{/if}
{/snippet}

{#snippet emptyState()}
	<EmptyState data-testid={empty.testId} title={empty.title} message={empty.message}>
		{#if !open}
			<Button variant="secondary" href={newHref} data-testid="{testId}-empty-create">
				{empty.action}
			</Button>
		{/if}
	</EmptyState>
{/snippet}

<PageHeader {title}>
	{#snippet actions()}
		{#if !open}
			<Button variant="primary" href={newHref} data-testid="{testId}-new">{m.admin_new()}</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if open}
	<form
		method="POST"
		action="?/create"
		use:enhance={guardSubmit}
		class="mb-8"
		data-testid="{testId}-create-form"
	>
		<Panel title={createTitle}>
			<div class="grid gap-4">
				{#each locales as code (code)}
					<div class="grid gap-3 {description ? 'sm:grid-cols-2' : ''}">
						<Field label={m.admin_name_in({ language: languageName(code, locale) })}>
							<Input
								data-testid="{testId}-name-{code}"
								name="name.{code}"
								maxlength={TRANSLATION_MAX}
								value={form?.values?.[`name.${code}`] ?? ''}
								placeholder={code === defaultLocale ? placeholder : undefined}
								aria-invalid={nameError && refusedLocale === code ? true : undefined}
							/>
						</Field>
						{#if description}
							<Field
								label={m.admin_description_in({ language: languageName(code, locale) })}
								error={form?.locale === code
									? textError(form, 'description', { max: TRANSLATION_MAX, required: false })
									: null}
							>
								<Textarea
									data-testid="{testId}-description-{code}"
									name="description.{code}"
									maxlength={TRANSLATION_MAX}
									value={form?.values?.[`description.${code}`] ?? ''}
									rows={2}
								/>
							</Field>
						{/if}
					</div>
				{/each}

				{#if nameError}
					<p data-testid="error-{testId}-name" class="text-sm text-danger">
						{refusedName}
					</p>
				{/if}

				<div class="flex flex-wrap items-center gap-2">
					<Button variant="primary" data-testid="{testId}-create">{m.admin_create()}</Button>
					<Button variant="ghost" href={localizePath(path, locale)} data-testid="{testId}-cancel">
						{m.admin_cancel()}
					</Button>
				</div>
			</div>
		</Panel>
	</form>
{/if}

<OrderedTable
	expectedField="expectedOrder"
	{sections}
	columns={[
		{ key: 'name', header: m.admin_name(), cell: nameCell },
		{ key: 'held', header: m.admin_category_holds(), cell: heldCell },
		{ key: 'missing', header: m.admin_category_languages(), cell: missingCell, hideBelow: 'md' }
	]}
	name={nameOfRow}
	action="?/reorder"
	testIdPrefix={testId}
	empty={emptyState}
	{refused}
/>
