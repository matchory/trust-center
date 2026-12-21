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
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const descriptionFor = (group: (typeof data.groups)[number], locale: string) =>
		group.translations.find((translation) => translation.locale === locale)?.description ?? '';
</script>

<PageHeader title={m.admin_control_groups()} />

<!-- A row refused because it changed since this page loaded: one notice for
     the list, whichever row was saved. -->
<StaleNotice {form} />

<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<Panel>
		<div class="grid gap-3">
			{#each data.locales as locale (locale)}
				<Field label={`${m.admin_name()} (${locale})`}>
					<Input data-testid="group-name-{locale}" name="name.{locale}" />
				</Field>

				<Field label={`${m.admin_description()} (${locale})`}>
					<Textarea data-testid="group-description-{locale}" name="description.{locale}" rows={2} />
				</Field>
			{/each}

			<!-- `slug` when no locale had a name to make the address from. -->
			{#if form?.field === 'name' || form?.field === 'slug'}
				<p data-testid="error-group-name" class="text-sm text-danger">
					{m.admin_category_name_required({
						language: languageName(form.locale ?? data.defaultLocale, data.locale)
					})}
				</p>
			{/if}

			<Button variant="primary" data-testid="group-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>

<ul class="divide-y rounded border border-line bg-panel">
	{#each data.groups as group (group.id)}
		<li class="p-4" data-testid="group-row-{group.slug}">
			<form
				method="POST"
				action="?/update"
				use:enhance={guardSubmit}
				class="flex flex-wrap items-end gap-3"
			>
				<input type="hidden" name="id" value={group.id} />
				<input type="hidden" name="expectedUpdatedAt" value={group.updatedAt.toISOString()} />
				<span class="font-medium">
					{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
				</span>

				{#each data.locales as locale (locale)}
					<Field label={locale}>
						<Input
							name="name.{locale}"
							value={group.names[locale] ?? ''}
							placeholder={m.admin_not_translated()}
						/>
					</Field>

					<Field label={`${m.admin_description()} (${locale})`}>
						<Textarea
							name="description.{locale}"
							rows={2}
							placeholder={m.admin_not_translated()}
							value={descriptionFor(group, locale)}
						/>
					</Field>
				{/each}

				<Button>{m.admin_save()}</Button>
			</form>
		</li>
	{:else}
		<!-- The form above is the first action, so the state has none of its own. -->
		<li>
			<EmptyState
				data-testid="control-groups-empty"
				title={m.admin_control_groups_empty_title()}
				message={m.admin_control_groups_empty_message()}
			/>
		</li>
	{/each}
</ul>
