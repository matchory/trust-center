<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '#lib/components/ui/Button.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import LocaleTabs from '#lib/components/admin/LocaleTabs.svelte';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.certification.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.scope];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	/** `<input type="date">` wants YYYY-MM-DD, and only ever means a UTC day here. */
	const dateValue = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : '');
</script>

<PageHeader title={data.certification.framework} />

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
	<input
		type="hidden"
		name="expectedUpdatedAt"
		value={data.certification.updatedAt.toISOString()}
	/>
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
				<Input name="slug" value={data.certification.slug} />
			</Field>

			<Field label={m.admin_framework()}>
				<Input name="framework" value={data.certification.framework} />
			</Field>

			<Field label={m.admin_issuer()}>
				<Input name="issuer" value={data.certification.issuer ?? ''} />
			</Field>

			<Field label={m.admin_valid_from()}>
				<Input type="date" name="validFrom" value={dateValue(data.certification.validFrom)} />
			</Field>

			<Field label={m.admin_valid_until()}>
				<Input type="date" name="validUntil" value={dateValue(data.certification.validUntil)} />
			</Field>

			<!-- The one way this field fails: the document was deleted after the page
			     loaded, and the operation names the field (`foreignKeyFields`). -->
			<Field
				label={m.admin_certificate()}
				error={form?.field === 'certificateDocumentId' ? m.admin_error_missing_document() : null}
			>
				<Select name="certificateDocumentId" data-testid="certification-document">
					<option value="">—</option>
					{#each data.documents as doc (doc.id)}
						<option value={doc.id} selected={doc.id === data.certification.certificateDocumentId}>
							{doc.titles[data.locale] ?? doc.titles[data.defaultLocale] ?? doc.slug}
						</option>
					{/each}
				</Select>
			</Field>

			<label class="flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="published"
					data-testid="certification-published"
					checked={data.certification.published}
				/>
				{m.admin_published()}
			</label>

			<Field label={m.admin_position()}>
				<Input name="position" type="number" value={data.certification.position} />
			</Field>

			<Button variant="primary" data-testid="certification-save-meta" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input
		type="hidden"
		name="expectedUpdatedAt"
		value={data.certification.updatedAt.toISOString()}
	/>
	<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
		{#snippet children(locale)}
			<Panel>
				<div class="grid gap-3">
					<Field label={m.admin_scope()}>
						<Textarea
							data-testid="translation-scope-{locale}"
							name="scope.{locale}"
							rows={3}
							value={translationFor(locale)?.scope ?? ''}
						/>
					</Field>

					{#if form?.field === 'scope' && form?.locale === locale}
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
		data-testid="certification-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
