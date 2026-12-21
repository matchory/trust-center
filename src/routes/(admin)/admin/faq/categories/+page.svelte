<script lang="ts">
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import { languageName } from '#lib/i18n/locale.ts';
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_categories()} />

<!-- A row refused because it changed since this page loaded: one notice for
     the list, whichever row was saved. -->
<StaleNotice {form} />

<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<Panel>
		<div class="grid gap-3">
			{#each data.locales as locale (locale)}
				<Field label={`${m.admin_name()} (${languageName(locale, data.locale)})`}>
					<Input data-testid="category-name-{locale}" name="name.{locale}" />
				</Field>
			{/each}

			<!-- `slug` when no locale had a name to make the address from. -->
			{#if form?.field === 'name' || form?.field === 'slug'}
				<p data-testid="error-category-name" class="text-sm text-danger">
					{m.admin_category_name_required({
						language: languageName(form.locale ?? data.defaultLocale, data.locale)
					})}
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
				<span class="font-medium">
					{nameOf(category.names, data.locale, data.defaultLocale) ?? category.slug}
				</span>

				{#each data.locales as locale (locale)}
					<Field label={languageName(locale, data.locale)}>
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
					{m.admin_category_name_required({
						language: languageName(form.locale ?? data.defaultLocale, data.locale)
					})}
				</p>
			{/if}
			{#if Object.keys(category.names).length === 0}
				<p data-testid="category-unnamed-{category.slug}" class="mt-2 text-sm text-warn">
					{m.admin_faq_category_unnamed()}
				</p>
			{/if}
		</li>
	{:else}
		<!-- The form above is the first action, so the state has none of its own. -->
		<li>
			<EmptyState
				data-testid="faq-categories-empty"
				title={m.admin_faq_categories_empty_title()}
				message={m.admin_faq_categories_empty_message()}
			/>
		</li>
	{/each}
</ul>
