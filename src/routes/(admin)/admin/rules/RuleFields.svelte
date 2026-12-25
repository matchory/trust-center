<script lang="ts">
	import { ACCESS_RULE_ACTIONS, SCOPE_TIERS } from '#lib/access-types.ts';
	import { labelOption } from '#lib/admin/labels.ts';
	import { RULE_ACTION } from '#lib/admin/words.ts';
	import Field from '#lib/components/ui/Field.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { tierLabel } from '#lib/portal/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageData } from './[id=uuid]/$types';

	/** The form around these needs the class `group/rule`, which the tier list is shown by. */
	let {
		rule,
		labels,
		form
	}: {
		rule: PageData['rule'] | null;
		labels: PageData['labels'];
		form: { field?: string; message?: string } | null | undefined;
	} = $props();

	let patternError = $derived.by(() => {
		if (form?.field !== 'pattern') return null;
		return form.message === 'public-suffix'
			? m.admin_error_pattern_public_suffix()
			: m.admin_error_pattern();
	});
</script>

<Field
	label={m.admin_rule_pattern()}
	hint={m.admin_rule_pattern_hint()}
	error={patternError}
	errorTestId="error-pattern"
>
	<Input
		data-testid="rule-pattern"
		name="pattern"
		value={rule?.pattern}
		required={rule === null}
		class="font-mono"
	/>
</Field>

<Field label={m.admin_rule_action()}>
	<Select data-testid="rule-action" name="action">
		{#each ACCESS_RULE_ACTIONS as action (action)}
			<option
				value={action}
				selected={action === (rule?.action ?? 'review')}
				data-reveals={action === 'auto_approve' ? 'tiers' : undefined}
			>
				{RULE_ACTION[action]()}
			</option>
		{/each}
	</Select>
</Field>

<!-- Shown by CSS, so it follows the select without JavaScript too. -->
<fieldset class="hidden gap-1 group-has-[[data-reveals=tiers]:checked]/rule:grid">
	<legend class="text-sm font-medium">{m.admin_rule_tiers()}</legend>
	{#each SCOPE_TIERS as tier (tier)}
		<label class="flex items-center gap-2 text-sm">
			<input
				data-testid="rule-tier-{tier}"
				type="checkbox"
				name="tiers"
				value={tier}
				defaultChecked={(rule?.tiers ?? ['request']).includes(tier)}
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
	<Input type="number" data-testid="rule-priority" name="priority" value={rule?.priority ?? 100} />
	<span class="text-sm text-ink-muted">{m.admin_priority_hint()}</span>
</Field>

<Field label={m.admin_rule_label()}>
	<Select data-testid="rule-required-label" name="requiredLabelId">
		<option value="" selected={!rule?.requiredLabelId}>
			{m.admin_rule_label_none()}
		</option>
		{#each labels as label (label.id)}
			<option value={label.id} selected={label.id === rule?.requiredLabelId}>
				{labelOption(label, labels)}
			</option>
		{/each}
	</Select>
	<span class="text-sm text-ink-muted">{m.admin_rule_label_hint()}</span>
</Field>

<Field label={m.admin_note()}>
	<Input data-testid="rule-note" name="note" value={rule?.note ?? ''} />
</Field>

{#if form?.field && form.field !== 'pattern' && form.message !== 'stale'}
	<p data-testid="error-rule" class="text-sm text-danger">{m.admin_error_required()}</p>
{/if}
