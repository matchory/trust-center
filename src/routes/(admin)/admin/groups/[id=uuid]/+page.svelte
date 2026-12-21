<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import CategoryEditor from '#lib/components/admin/CategoryEditor.svelte';
	import Field from '#lib/components/ui/Field.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let documents = $derived(data.group.documentCount);
</script>

{#snippet extra(formId: string)}
	<Panel>
		<Field
			label={m.admin_group_agreement()}
			error={form?.field === 'ndaTemplateId' ? m.admin_group_agreement_gone() : null}
		>
			<Select name="ndaTemplateId" form={formId} data-testid="group-agreement">
				<option value="" selected={data.group.ndaTemplateId === null}>
					{m.admin_agreement_default_template_none()}
				</option>
				{#each data.templates as template (template.id)}
					<option value={template.id} selected={template.id === data.group.ndaTemplateId}>
						{nameOf(template.names, data.locale, data.defaultLocale) ?? template.slug}
					</option>
				{/each}
			</Select>
		</Field>
	</Panel>

	<Panel title={m.admin_group_members()} count={documents}>
		<div class="grid gap-3 text-sm">
			{#if data.members.length > 0}
				<ul class="grid gap-1" data-testid="group-members">
					{#each data.members as doc (doc.id)}
						<li>
							<a
								href={localizePath(`/admin/documents/${doc.id}`, data.locale)}
								class="underline underline-offset-4"
							>
								{nameOf(doc.titles, data.locale, data.defaultLocale) ?? doc.slug}
							</a>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="text-ink-muted" data-testid="group-members-empty">
					{m.admin_group_members_none()}
				</p>
			{/if}
			<p class="text-ink-muted">{m.admin_group_members_hint()}</p>
		</div>
	</Panel>
{/snippet}

<CategoryEditor
	title={data.name}
	item={{ names: data.group.names, descriptions: data.group.descriptions }}
	versioned={false}
	locale={data.locale}
	locales={data.locales}
	defaultLocale={data.defaultLocale}
	{form}
	testId="group"
	description
	meta={m.admin_group_members_count({ count: documents })}
	history={data.history}
	historyHref={data.staff.role === 'admin'
		? `${localizePath('/admin/audit', data.locale)}?subjectType=access_group&subjectId=${data.group.id}`
		: null}
	deletable={data.grants === 0}
	deleteSentence={m.admin_group_delete_sentence({ count: documents })}
	deleteConfirm={m.admin_group_delete_confirm({ name: data.name })}
	blockedSentence={m.admin_group_delete_blocked({ count: data.grants })}
	refusedSentence={m.admin_group_in_use()}
	{extra}
	fieldLabels={{ ndaTemplateId: m.admin_group_agreement() }}
/>
