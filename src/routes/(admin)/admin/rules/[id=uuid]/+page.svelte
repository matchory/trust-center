<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import RuleFields from '../RuleFields.svelte';
	import { localizePath } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader
	title={data.rule.pattern}
	back={{ href: localizePath('/admin/rules', data.locale), label: m.nav_rules() }}
/>

<form method="POST" action="?/saveMeta" use:enhance={guardSubmit} class="mb-8 grid max-w-lg gap-3">
	<Panel>
		<div class="grid gap-3">
			<RuleFields rule={data.rule} labels={data.labels} />

			{#if form?.field === 'pattern'}
				<p data-testid="error-pattern" class="text-sm text-danger">{m.admin_error_pattern()}</p>
			{:else if form?.field}
				<p data-testid="error-rule" class="text-sm text-danger">{m.admin_error_required()}</p>
			{:else if form?.saved}
				<p data-testid="rule-saved" class="text-sm text-ok">{m.admin_saved()}</p>
			{/if}

			<Button variant="primary" data-testid="rule-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<form method="POST" action="?/remove" use:enhance={guardSubmit} class="mt-10">
	<Button
		variant="danger"
		data-testid="rule-delete"
		onclick={(event) => {
			if (!confirm(m.admin_confirm_delete())) event.preventDefault();
		}}
	>
		{m.admin_delete()}
	</Button>
</form>
