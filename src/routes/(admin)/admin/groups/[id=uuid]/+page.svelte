<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader
	title={data.group.names[data.locale] ?? data.group.names[data.defaultLocale] ?? data.group.slug}
/>

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<Panel>
		<div class="grid gap-3">
			<Field
				label={m.admin_slug()}
				hint={m.admin_slug_hint()}
				error={form?.field === 'slug'
					? form.message === 'duplicate'
						? m.admin_error_slug_taken()
						: m.admin_error_slug()
					: null}
			>
				<Input name="slug" value={data.group.slug} required />
			</Field>
			<Field label={m.admin_position()}>
				<Input name="position" type="number" value={data.group.position} />
			</Field>
			<Field label={m.admin_group_agreement()}>
				<Select name="ndaTemplateId" data-testid="group-agreement">
					<option value="" selected={data.group.ndaTemplateId === null}>
						{m.admin_agreement_default_template_none()}
					</option>
					{#each data.templates as template (template.id)}
						<option value={template.id} selected={template.id === data.group.ndaTemplateId}>
							{template.names[data.locale] ?? template.names[data.defaultLocale] ?? template.slug}
						</option>
					{/each}
				</Select>
			</Field>
			<Button data-testid="group-save-meta" class="justify-self-start">{m.admin_save()}</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<Panel>
		<div class="grid gap-3">
			{#each data.locales as locale (locale)}
				<Field label={`${m.admin_name()} (${locale})`}>
					<Input
						data-testid="group-name-{locale}"
						name="name.{locale}"
						value={data.group.names[locale] ?? ''}
						placeholder={m.admin_not_translated()}
					/>
				</Field>
				<Field label={`${m.admin_group_description()} (${locale})`}>
					<Textarea
						data-testid="group-description-{locale}"
						name="description.{locale}"
						rows={2}
						value={data.group.descriptions[locale] ?? ''}
					/>
				</Field>
			{/each}
			<Button data-testid="group-save" class="justify-self-start">{m.admin_save()}</Button>
		</div>
	</Panel>
</form>

<section class="mb-8">
	<Panel>
		<h2 class="mb-2 font-medium">{m.admin_group_members()}</h2>
		<p class="text-sm text-ink-muted">
			{m.admin_group_members_count({ count: data.group.documentCount })} ·
			{m.admin_group_members_hint()}
		</p>
	</Panel>
</section>

<form method="POST" action="?/remove" use:enhance={guardSubmit}>
	{#if form?.message === 'in_use'}
		<p data-testid="group-in-use" class="mb-2 text-sm text-danger">{m.admin_group_in_use()}</p>
	{/if}
	<Button variant="danger" data-testid="group-delete">
		{m.admin_delete()}
	</Button>
</form>
