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
	import {
		PORTAL_SECTION_KEYS,
		POSTURE_LINK_KINDS,
		POSTURE_STATUSES,
		type PostureLinkKind
	} from '#lib/content-types.ts';
	import { postureSectionLabel, postureStatusLabel } from '#lib/admin/posture.ts';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const translationFor = (locale: string) =>
		data.statement.translations.find((translation) => translation.locale === locale) ?? null;

	const completenessFor = (locale: string) => {
		const translation = translationFor(locale);
		const fields = [translation?.label, translation?.statement];
		return { missing: fields.filter((field) => !field).length, total: fields.length };
	};

	const linkKindLabel = (kind: PostureLinkKind) =>
		({
			none: m.admin_posture_link_none(),
			document: m.admin_posture_link_document(),
			section: m.admin_posture_link_section(),
			url: m.admin_posture_link_url()
		})[kind];

	// Only the target field for the chosen kind is shown; the action ignores the
	// other two, so switching kinds never leaves a stale target behind.
	// svelte-ignore state_referenced_locally
	let linkKind = $state<PostureLinkKind>(data.statement.linkKind);
</script>

<PageHeader title={data.breadcrumb} />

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
	<input type="hidden" name="expectedUpdatedAt" value={data.statement.updatedAt.toISOString()} />
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_slug()} hint={m.admin_slug_hint()}>
				<Input name="slug" value={data.statement.slug} />
			</Field>

			<Field label={m.admin_posture_status()} hint={m.admin_posture_status_hint()}>
				<Select name="status" data-testid="posture-status">
					{#each POSTURE_STATUSES as status (status)}
						<option value={status} selected={status === data.statement.status}>
							{postureStatusLabel(status)}
						</option>
					{/each}
				</Select>
			</Field>

			<Field label={m.admin_posture_link()}>
				<Select
					name="linkKind"
					data-testid="posture-link-kind"
					onchange={(event) => (linkKind = event.currentTarget.value as PostureLinkKind)}
				>
					{#each POSTURE_LINK_KINDS as kind (kind)}
						<option value={kind} selected={kind === linkKind}>{linkKindLabel(kind)}</option>
					{/each}
				</Select>
			</Field>

			{#if linkKind === 'document'}
				<Field
					label={m.admin_posture_link_document_field()}
					error={form?.field === 'linkDocumentId' ? m.admin_posture_error_link_target() : null}
				>
					<Select name="linkDocumentId" data-testid="posture-link-document">
						<option value="">—</option>
						{#each data.documents as doc (doc.id)}
							<option value={doc.id} selected={doc.id === data.statement.linkDocumentId}>
								{doc.titles[data.locale] ?? doc.titles[data.defaultLocale] ?? doc.slug}
							</option>
						{/each}
					</Select>
				</Field>
			{:else if linkKind === 'section'}
				<Field
					label={m.admin_posture_link_section_field()}
					error={form?.field === 'linkSection' ? m.admin_posture_error_link_target() : null}
				>
					<Select name="linkSection" data-testid="posture-link-section">
						<option value="">—</option>
						{#each PORTAL_SECTION_KEYS as section (section)}
							<option value={section} selected={section === data.statement.linkSection}>
								{postureSectionLabel(section)}
							</option>
						{/each}
					</Select>
				</Field>
			{:else if linkKind === 'url'}
				<Field
					label={m.admin_posture_link_url_field()}
					hint={m.admin_posture_link_url_hint()}
					error={form?.field === 'linkUrl' ? m.admin_posture_error_link_url() : null}
				>
					<Input
						type="url"
						name="linkUrl"
						data-testid="posture-link-url"
						value={data.statement.linkUrl ?? ''}
					/>
				</Field>
			{/if}

			<label class="flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="published"
					data-testid="posture-published"
					checked={data.statement.published}
				/>
				{m.admin_published()}
			</label>

			<Field label={m.admin_posture_position()} hint={m.admin_posture_position_hint()}>
				<Input name="position" type="number" value={data.statement.position} />
			</Field>

			{#if form?.field === 'slug'}
				<p data-testid="error-slug" class="text-sm text-danger">
					{form.message === 'duplicate' ? m.admin_error_slug_taken() : m.admin_error_slug()}
				</p>
			{/if}

			<Button variant="primary" data-testid="posture-save-meta" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/saveTranslations" use:enhance={guardSubmit} class="mb-8">
	<!-- The version this page loaded: saving over a newer one is refused
	     rather than silently overwriting it (operations spec §Operations). -->
	<input type="hidden" name="expectedUpdatedAt" value={data.statement.updatedAt.toISOString()} />
	<LocaleTabs locales={data.locales} initial={data.locale} completeness={completenessFor}>
		{#snippet children(locale)}
			<Panel>
				<div class="grid gap-3">
					<Field label={m.admin_posture_label()} hint={m.admin_posture_label_hint()}>
						<Input
							data-testid="translation-label-{locale}"
							name="label.{locale}"
							value={translationFor(locale)?.label ?? ''}
						/>
					</Field>

					<Field label={m.admin_posture_statement()} hint={m.admin_posture_statement_hint()}>
						<Textarea
							data-testid="translation-statement-{locale}"
							name="statement.{locale}"
							rows={3}
							value={translationFor(locale)?.statement ?? ''}
						/>
					</Field>

					{#if (form?.field === 'label' || form?.field === 'statement') && form?.locale === locale}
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
		data-testid="posture-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
