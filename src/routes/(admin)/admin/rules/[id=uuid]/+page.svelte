<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import StaleNotice from '#lib/components/admin/StaleNotice.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import RuleFields from '../RuleFields.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

{#snippet version()}
	<input type="hidden" name="expectedVersion" value={data.rule.version} />
{/snippet}

<PageHeader title={data.rule.pattern} />

<StaleNotice {form} />

<form
	method="POST"
	action="?/saveMeta"
	use:enhance={guardSubmit}
	class="group/rule mb-8 grid max-w-2xl gap-3"
>
	{@render version()}
	<Panel>
		<div class="grid gap-3">
			<RuleFields rule={data.rule} labels={data.labels} {form} />

			{#if form?.saved}
				<p data-testid="rule-saved" class="text-sm text-ok">{m.admin_saved()}</p>
			{/if}

			<Button variant="primary" data-testid="rule-save" class="justify-self-start">
				{m.admin_save()}
			</Button>
		</div>
	</Panel>
</form>

<div class="mt-10">
	<ConfirmAction
		action="?/remove"
		testId="rule-delete"
		label={m.admin_delete()}
		sentence={m.admin_rule_delete_confirm({ pattern: data.rule.pattern })}
		fields={version}
	/>
</div>
