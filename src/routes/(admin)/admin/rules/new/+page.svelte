<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import RuleFields from '../RuleFields.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageHeader title={m.admin_new_rule_title()} />

<form method="POST" use:enhance={guardSubmit} class="group/rule grid max-w-2xl gap-4">
	<Panel>
		<div class="grid gap-4">
			<RuleFields rule={null} labels={data.labels} {form} />

			<Button variant="primary" data-testid="rule-create" class="justify-self-start">
				{m.admin_create()}
			</Button>
		</div>
	</Panel>
</form>
