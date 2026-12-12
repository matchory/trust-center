<script lang="ts">
	import { enhance } from '$app/forms';
	import Badge from '#lib/components/ui/Badge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import DescriptionList from '#lib/components/ui/DescriptionList.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import { CONTROL_STATUSES } from '#lib/content-types.ts';
	import { CONTROL_STATUS_TONE, controlStatusLabel } from '#lib/admin/words.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.control.translations.find((translation) => translation.locale === locale) ?? null;

	/**
	 * `title` only. `description` is deliberately excluded: the column is
	 * nullable (`db/schema/controls.ts:69` — `text('description')`, no
	 * `.notNull()`), so a locale an operator chose to leave without a
	 * description is *complete*, not one field short. Counting it left a
	 * permanent amber "missing" on a finished translation, which on a compliance
	 * console reads as unfinished work.
	 */
	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.title];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};
</script>

<PageHeader title={data.breadcrumb} />

<!-- Either form refused because the record changed since this page loaded:
     a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<div class="mb-8">
	<DescriptionList>
		<dt>{m.admin_status()}</dt>
		<dd>
			<Badge tone={CONTROL_STATUS_TONE[data.control.status]} data-testid="control-status-badge">
				{controlStatusLabel(data.control.status)}
			</Badge>
		</dd>
	</DescriptionList>
</div>

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid max-w-lg gap-3">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.control.updatedAt.toISOString()} />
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
				<Input name="slug" value={data.control.slug} />
			</Field>

			<!-- A group or an evidence document fails one way: it was deleted
			     after the page loaded, and the operation names the field
			     (`foreignKeyFields`). -->
			<Field
				label={m.admin_group()}
				error={form?.field === 'groupId' ? m.admin_error_missing_group() : null}
			>
				<Select name="groupId">
					{#each data.groups as group (group.id)}
						<option value={group.id} selected={group.id === data.control.groupId}>
							{group.names[data.locale] ?? group.names[data.defaultLocale] ?? group.slug}
						</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_status()}>
				<Select data-testid="control-status" name="status">
					{#each CONTROL_STATUSES as status (status)}
						<option value={status} selected={status === data.control.status}>
							{controlStatusLabel(status)}
						</option>
					{/each}
				</Select>
			</Field>

			<label class="flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="published"
					data-testid="control-published"
					checked={data.control.published}
				/>
				{m.admin_published()}
			</label>

			<Field
				label={m.admin_evidence()}
				error={form?.field === 'evidence' ? m.admin_error_missing_document() : null}
			>
				<Select name="evidence" multiple size={5} data-testid="control-evidence">
					{#each data.documents as doc (doc.id)}
						<option value={doc.id} selected={data.control.evidenceDocumentIds.includes(doc.id)}>
							{doc.titles[data.locale] ?? doc.titles[data.defaultLocale] ?? doc.slug}
						</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_position()}>
				<Input name="position" type="number" value={data.control.position} />
			</Field>

			<Button variant="primary" data-testid="control-save-meta" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.control.updatedAt.toISOString()} />
	<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
		{#snippet children(locale)}
			<Panel>
				<div class="grid gap-3">
					<Field label={m.admin_title()}>
						<Input
							data-testid="translation-title-{locale}"
							name="title.{locale}"
							value={translationFor(locale)?.title ?? ''}
						/>
					</Field>

					<Field label={m.admin_description()}>
						<Textarea
							data-testid="translation-description-{locale}"
							name="description.{locale}"
							rows={3}
							value={translationFor(locale)?.description ?? ''}
						/>
					</Field>

					{#if form?.field === 'title' && form?.locale === locale}
						<p class="text-sm text-danger">{m.admin_error_required()}</p>
					{/if}
				</div>
			</Panel>
		{/snippet}
	</LocaleTabs>

	<Button variant="primary" data-testid="translation-save" class="mt-3">
		{m.admin_save()}
	</Button>
</form>

<form method="POST" action="?/remove" use:enhance={guardSubmit} class="mt-10">
	<Button
		variant="danger"
		data-testid="control-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
