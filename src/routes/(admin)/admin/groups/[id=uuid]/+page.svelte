<script lang="ts">
	import { nameOf, namesApart } from '#lib/admin/names.ts';
	import CategoryEditor from '#lib/components/admin/CategoryEditor.svelte';
	import DocumentPicker from '#lib/components/admin/editor/DocumentPicker.svelte';
	import { tierLabel } from '#lib/portal/words.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let goneDocuments = $derived(form && 'gone' in form ? (form.gone ?? []) : []);
	let documents = $derived(data.group.documentCount);
	let options = $derived(
		data.documents.map((doc) => ({
			id: doc.id,
			title: nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug,
			tier: tierLabel(doc.tier, 'list')
		}))
	);

	let agreementNames = $derived(namesApart(data.templates, data.locale, data.defaultLocale));
</script>

{#snippet extra()}
	<Panel>
		<Field
			label={m.admin_group_agreement()}
			error={form?.field === 'agreementId' ? m.admin_group_agreement_gone() : null}
		>
			<Select name="agreementId" data-testid="group-agreement">
				<option value="" selected={data.group.ndaTemplateId === null}>
					{m.admin_agreement_default_template_none()}
				</option>
				{#each data.templates as template (template.id)}
					<option value={template.id} selected={template.id === data.group.ndaTemplateId}>
						{agreementNames[template.id]}
					</option>
				{/each}
			</Select>
		</Field>
	</Panel>

	<Panel title={m.admin_group_members()} count={documents}>
		<div class="grid gap-3 text-sm">
			<!-- `_`-prefixed, so the save bar never counts them. -->
			<DocumentPicker
				name="members"
				baseName="_membersLoaded"
				{options}
				selected={data.group.documentIds}
				label={m.admin_group_members()}
				none={m.admin_group_members_none()}
				add={m.admin_group_members_add()}
				href={(id) => localizePath(`/admin/documents/${id}`, data.locale)}
			/>
			{#if goneDocuments.length > 0}
				<div role="alert" class="grid gap-1 text-warn" data-testid="members-gone">
					{#each goneDocuments as name, index (index)}
						<p>
							{name === null
								? m.admin_group_member_gone_unnamed()
								: m.admin_group_member_gone({ name })}
						</p>
					{/each}
				</div>
			{/if}
			{#if form?.field === 'members'}
				<p class="text-danger">{m.admin_error_missing_document()}</p>
			{/if}
			<p class="text-ink-muted" data-testid="group-running-grants">
				{data.grants.running === 0
					? m.admin_group_running_grants_none()
					: m.admin_group_running_grants({ count: data.grants.running })}
			</p>
			<p class="text-ink-muted">{m.admin_group_members_hint()}</p>
		</div>
	</Panel>
{/snippet}

<CategoryEditor
	title={data.name}
	item={data.group}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	keepLocale={data.defaultLocale}
	{form}
	testId="group"
	description
	meta={m.admin_group_members_count({ count: documents })}
	history={data.history}
	subjectType="access_group"
	deletable={data.grants.all === 0}
	deleteSentence={m.admin_group_delete_sentence({ count: documents })}
	deleteConfirm={m.admin_group_delete_confirm({ name: data.name })}
	blockedSentence={m.admin_group_delete_blocked({ count: data.grants.all })}
	refusedSentence={m.admin_group_in_use()}
	{extra}
	fieldLabels={{ agreementId: m.admin_group_agreement(), members: m.admin_group_members() }}
/>
