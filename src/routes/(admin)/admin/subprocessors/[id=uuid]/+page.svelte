<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.subprocessor.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.purpose, translation?.dataCategories];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	/** `<input type="date">` wants YYYY-MM-DD, and only ever means a UTC day here. */
	const dateValue = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : '');
</script>

<PageHeader title={data.subprocessor.name} />

<!-- Either form refused because the record changed since this page loaded:
     a person's edit, or their agent's, landed first. -->
{#if form?.message === 'stale'}
	<p role="alert" data-testid="stale-edit" class="mb-4 text-sm text-danger">
		{m.admin_error_stale()}
	</p>
{/if}

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid max-w-lg gap-3">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.subprocessor.updatedAt.toISOString()} />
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
				<Input name="slug" value={data.subprocessor.slug} />
			</Field>

			<Field label={m.admin_name()}>
				<Input name="name" value={data.subprocessor.name} />
			</Field>

			<Field label={m.admin_legal_entity()}>
				<Input name="legalEntity" value={data.subprocessor.legalEntity} />
			</Field>

			<Field label={m.subprocessors_country()}>
				<Input name="country" maxlength={2} value={data.subprocessor.country} />
			</Field>

			<Field label={m.subprocessors_region()}>
				<Input name="region" value={data.subprocessor.region} />
			</Field>

			<Field label={m.admin_hosting_provider()}>
				<Input name="hostingProvider" value={data.subprocessor.hostingProvider ?? ''} />
			</Field>

			<Field
				label={m.admin_dpa_url()}
				error={form?.field === 'dpaUrl' ? m.admin_dpa_url_error() : null}
			>
				<Input
					name="dpaUrl"
					type="url"
					invalid={form?.field === 'dpaUrl'}
					value={data.subprocessor.dpaUrl ?? ''}
				/>
			</Field>

			<Field label={m.admin_started_at()}>
				<Input type="date" name="startedAt" value={dateValue(data.subprocessor.startedAt)} />
			</Field>

			<Field label={m.admin_ended_at()}>
				<Input
					type="date"
					name="endedAt"
					data-testid="subprocessor-ended-at"
					value={dateValue(data.subprocessor.endedAt)}
				/>
			</Field>

			<label class="flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="published"
					data-testid="subprocessor-published"
					checked={data.subprocessor.published}
				/>
				{m.admin_published()}
			</label>

			<Field label={m.admin_position()}>
				<Input name="position" type="number" value={data.subprocessor.position} />
			</Field>

			<Button variant="primary" data-testid="subprocessor-save-meta" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.subprocessor.updatedAt.toISOString()} />
	<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
		{#snippet children(locale)}
			<Panel>
				<div class="grid gap-3">
					<Field label={m.subprocessors_purpose()}>
						<Textarea
							data-testid="translation-purpose-{locale}"
							name="purpose.{locale}"
							rows={2}
							value={translationFor(locale)?.purpose ?? ''}
						/>
					</Field>

					<Field label={m.subprocessors_data()}>
						<Textarea
							data-testid="translation-datacategories-{locale}"
							name="dataCategories.{locale}"
							rows={2}
							value={translationFor(locale)?.dataCategories ?? ''}
						/>
					</Field>

					{#if (form?.field === 'purpose' || form?.field === 'dataCategories') && form?.locale === locale}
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
		data-testid="subprocessor-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
