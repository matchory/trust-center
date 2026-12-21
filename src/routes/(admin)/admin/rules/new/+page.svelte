<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import RuleFields from '../RuleFields.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={`${m.nav_rules()} · ${m.admin_new()}`} />

<form method="POST" use:enhance={guardSubmit} class="grid max-w-lg gap-4">
	<Panel>
		<div class="grid gap-4">
			<RuleFields labels={data.labels} />

			{#if form?.field === 'pattern'}
				<p data-testid="error-pattern" class="text-sm text-danger">{m.admin_error_pattern()}</p>
			{:else if form?.field}
				<p data-testid="error-rule" class="text-sm text-danger">{m.admin_error_required()}</p>
			{/if}

			<Button variant="primary" data-testid="rule-create" class="justify-self-start">
				{m.admin_new()}
			</Button>
		</div>
	</Panel>
</form>
