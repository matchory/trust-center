<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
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
	import { UPDATE_KINDS } from '#lib/content-types.ts';
	import { updateKindLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.post.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.title, translation?.body];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	/** `<input type="datetime-local">` wants YYYY-MM-DDTHH:mm, no zone suffix. */
	const dateTimeValue = (date: Date | null) => (date ? date.toISOString().slice(0, 16) : '');
</script>

<PageHeader title={data.breadcrumb} />

<!-- Any of the page's forms refused because the update changed since this
     page loaded: a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<div class="mb-8">
	<DescriptionList>
		<dt>{m.admin_kind()}</dt>
		<dd>
			<Badge data-testid="update-kind-badge">{updateKindLabel(data.post.kind)}</Badge>
		</dd>
	</DescriptionList>
</div>

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid max-w-lg gap-3">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.post.updatedAt.toISOString()} />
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
				<Input name="slug" value={data.post.slug} />
			</Field>

			<Field label={m.admin_kind()}>
				<Select data-testid="update-kind" name="kind">
					{#each UPDATE_KINDS as kind (kind)}
						<option value={kind} selected={kind === data.post.kind}>{updateKindLabel(kind)}</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_published_at()}>
				<Input
					type="datetime-local"
					name="publishedAt"
					data-testid="update-published-at"
					value={dateTimeValue(data.post.publishedAt)}
				/>
			</Field>

			<Field label={m.admin_announced_subprocessors()}>
				<div class="grid gap-1">
					{#each data.subprocessors as item (item.id)}
						<label class="flex items-center gap-2">
							<input
								type="checkbox"
								name="subprocessorIds"
								value={item.id}
								data-testid="update-subprocessor-{item.slug}"
								checked={data.post.subprocessorIds.includes(item.id)}
							/>
							<span>{item.name}</span>
						</label>
					{/each}
				</div>
			</Field>

			<Button variant="primary" data-testid="update-save-meta" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.post.updatedAt.toISOString()} />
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

					<Field label={m.admin_body()}>
						<Textarea
							data-testid="translation-body-{locale}"
							name="body.{locale}"
							rows={5}
							value={translationFor(locale)?.body ?? ''}
						/>
					</Field>

					{#if (form?.field === 'title' || form?.field === 'body') && form?.locale === locale && form?.message !== 'too-long'}
						<p class="text-sm text-danger">{m.admin_error_required()}</p>
					{/if}
				</div>
			</Panel>
		{/snippet}
	</LocaleTabs>

	<!-- Outside the tabs: the locale at fault may be one the operator never opened. -->
	{#if form?.message === 'too-long'}
		<p data-testid="translation-too-long" class="mt-3 text-sm text-danger">
			{m.admin_translation_too_long({ locale: form.locale ?? '' })}
		</p>
	{/if}

	<Button variant="primary" data-testid="translation-save" class="mt-3">
		{m.admin_save()}
	</Button>
</form>

<form method="POST" action="?/remove" use:enhance={guardSubmit} class="mt-10">
	<Button
		variant="danger"
		data-testid="update-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
