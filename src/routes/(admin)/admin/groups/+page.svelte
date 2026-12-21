<script lang="ts">
	import { nameOf } from '#lib/admin/names.ts';
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { localizePath } from '#lib/i18n/locale.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.nav_groups()} />

<form method="POST" action="?/create" use:enhance={guardSubmit} class="mb-8 grid gap-3">
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_slug()}>
				<Input data-testid="group-slug" name="slug" required />
			</Field>

			<Field label={m.admin_position()}>
				<Input name="position" type="number" value="0" />
			</Field>

			{#if form?.field === 'slug'}
				<p data-testid="error-slug" class="text-sm text-danger">{m.admin_error_slug()}</p>
			{/if}

			<Button variant="primary" data-testid="group-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>

{#if data.groups.length === 0}
	<!-- No action of its own: the form above is where the first group is made. -->
	<EmptyState
		data-testid="groups-empty"
		title={m.admin_groups_empty_title()}
		message={m.admin_groups_empty_message()}
	/>
{:else}
	<ul class="divide-y rounded border border-line bg-panel">
		{#each data.groups as group (group.id)}
			<li class="flex flex-wrap items-center gap-3 p-4" data-testid="group-row-{group.slug}">
				<a
					href={localizePath(`/admin/groups/${group.id}`, data.locale)}
					class="font-medium underline"
				>
					{nameOf(group.names, data.locale, data.defaultLocale) ?? group.slug}
				</a>
				<span data-testid="group-member-count" class="text-sm text-ink-muted">
					{m.admin_group_members_count({ count: group.documentCount })}
				</span>
			</li>
		{/each}
	</ul>
{/if}
