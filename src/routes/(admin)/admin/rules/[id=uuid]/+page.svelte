<script lang="ts">
	import { enhance } from '$app/forms';
	import { guardSubmit } from '#lib/admin/submit-guard.svelte.ts';
	import { ACCESS_RULE_ACTIONS, SCOPE_TIERS } from '#lib/access-types.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmAction from '#lib/components/admin/ConfirmAction.svelte';
	import Panel from '#lib/components/ui/Panel.svelte';
	import PageHeader from '#lib/components/ui/PageHeader.svelte';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// A label by what it means where one is written down, its key beside it:
	// the key is the API's contract, the description what a person reads.
	const labelName = (label: { key: string; description: string | null }) =>
		label.description ? `${label.description} (${label.key})` : label.key;

	const ACTION_LABEL: Record<string, () => string> = {
		auto_approve: () => m.admin_rule_action_auto_approve(),
		review: () => m.admin_rule_action_review(),
		deny: () => m.admin_rule_action_deny()
	};
</script>

<PageHeader title={data.rule.pattern} />

<form
	method="POST"
	action="?/saveMeta"
	use:enhance={guardSubmit}
	class="group/rule mb-8 grid max-w-lg gap-3"
>
	<Panel>
		<div class="grid gap-3">
			<Field label={m.admin_rule_pattern()}>
				<Input
					data-testid="rule-pattern"
					name="pattern"
					value={data.rule.pattern}
					class="font-mono"
				/>
				<span class="text-sm text-ink-muted">{m.admin_rule_pattern_hint()}</span>
			</Field>

			<Field label={m.admin_rule_action()}>
				<Select data-testid="rule-action" name="action">
					{#each ACCESS_RULE_ACTIONS as action (action)}
						<option
							value={action}
							selected={action === data.rule.action}
							data-reveals={action === 'auto_approve' ? 'tiers' : undefined}
						>
							{ACTION_LABEL[action]?.() ?? action}
						</option>
					{/each}
				</Select>
			</Field>

			<!-- Only for automatic approval, the one decision the tiers bound: shown
			     by CSS (`:has`) as the decision is chosen, so it follows the select on
			     the server's HTML and without JavaScript too. -->
			<fieldset class="hidden gap-1 group-has-[[data-reveals=tiers]:checked]/rule:grid">
				<legend class="text-sm font-medium">{m.admin_rule_tiers()}</legend>
				{#each SCOPE_TIERS as tier (tier)}
					<label class="flex items-center gap-2 text-sm">
						<input
							data-testid="rule-tier-{tier}"
							type="checkbox"
							name="tiers"
							value={tier}
							checked={data.rule.tiers.includes(tier)}
						/>
						{tierLabel(tier, 'list')}
						{#if tier === 'nda'}
							<span class="text-ink-muted">{m.admin_rule_tier_nda_pending()}</span>
						{/if}
					</label>
				{/each}
				<span class="text-sm text-ink-muted">{m.admin_rule_tiers_hint()}</span>
			</fieldset>

			<Field label={m.admin_priority()}>
				<Input
					type="number"
					data-testid="rule-priority"
					name="priority"
					value={data.rule.priority}
				/>
				<span class="text-sm text-ink-muted">{m.admin_priority_hint()}</span>
			</Field>

			<Field label={m.admin_rule_label()}>
				<Select data-testid="rule-required-label" name="requiredLabelId">
					<option value="" selected={data.rule.requiredLabelId === null}>
						{m.admin_rule_label_none()}
					</option>
					{#each data.labels as label (label.id)}
						<option value={label.id} selected={label.id === data.rule.requiredLabelId}>
							{labelName(label)}
						</option>
					{/each}
				</Select>
				<span class="text-sm text-ink-muted">{m.admin_rule_label_hint()}</span>
			</Field>

			<Field label={m.admin_note()}>
				<Input data-testid="rule-note" name="note" value={data.rule.note ?? ''} />
			</Field>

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

<div class="mt-10">
	<ConfirmAction
		action="?/remove"
		testId="rule-delete"
		label={m.admin_delete()}
		sentence={m.admin_rule_delete_confirm({ pattern: data.rule.pattern })}
	/>
</div>
