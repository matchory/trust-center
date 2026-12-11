<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// The missing language named in the reader's own: "in German", "auf Deutsch".
	const languageName = (locale: string) =>
		new Intl.DisplayNames([data.locale], { type: 'language' }).of(locale) ?? locale;
</script>

<PageHeader title={m.admin_categories()} />

<!-- A row refused because it changed since this page loaded: one notice for
     the list, whichever row was saved. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_slug()}>
				<Input data-testid="category-slug" name="slug" required />
			</Field>

			{#each data.locales as locale (locale)}
				<Field label={`${m.admin_name()} (${locale})`}>
					<Input data-testid="category-name-{locale}" name="name.{locale}" />
				</Field>
			{/each}

			{#if form?.field === 'slug'}
				<p data-testid="error-slug" class="text-sm text-danger">{m.admin_error_slug()}</p>
			{/if}
			{#if form?.field === 'name'}
				<p data-testid="error-category-name" class="text-sm text-danger">
					{m.admin_category_name_required({ language: languageName(form.locale ?? '') })}
				</p>
			{/if}

			<Button variant="primary" data-testid="category-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>

<ul class="divide-y rounded border border-line bg-panel">
	{#each data.categories as category (category.id)}
		<li class="p-4" data-testid="category-row-{category.slug}">
			<form
				method="POST"
				action="?/update"
				use:enhance={guardSubmit}
				class="flex flex-wrap items-end gap-3"
			>
				<input type="hidden" name="id" value={category.id} />
				<input type="hidden" name="expectedUpdatedAt" value={category.updatedAt.toISOString()} />
				<span class="font-medium">{category.names[data.locale] ?? category.slug}</span>
				<span class="font-mono text-sm text-ink-muted">{category.slug}</span>

				{#each data.locales as locale (locale)}
					<Field label={locale}>
						<Input
							data-testid="category-{category.slug}-name-{locale}"
							name="name.{locale}"
							value={category.names[locale] ?? ''}
							placeholder={m.admin_not_translated()}
						/>
					</Field>
				{/each}

				<Button data-testid="category-save-{category.slug}">{m.admin_save()}</Button>
			</form>
			{#if form?.field === `name.${category.id}`}
				<p data-testid="error-category-name-{category.slug}" class="mt-2 text-sm text-danger">
					{m.admin_category_name_required({ language: languageName(form.locale ?? '') })}
				</p>
			{/if}
			{#if Object.keys(category.names).length === 0}
				<p data-testid="category-unnamed-{category.slug}" class="mt-2 text-sm text-warn">
					{m.admin_category_unnamed()}
				</p>
			{/if}
		</li>
	{:else}
		<li class="p-4 text-ink-muted">{m.admin_no_entries()}</li>
	{/each}
</ul>
