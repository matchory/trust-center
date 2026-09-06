<script lang="ts">
	import { enhance } from '$app/forms';
	import { ACCESS_RULE_ACTIONS, SCOPE_TIERS } from '$lib/access-types';
	import FormField from '$lib/components/admin/FormField.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const ACTION_LABEL: Record<string, () => string> = {
		auto_approve: () => m.admin_rule_action_auto_approve(),
		review: () => m.admin_rule_action_review(),
		deny: () => m.admin_rule_action_deny()
	};
</script>

<h1 class="mb-6 text-2xl font-semibold">{m.nav_rules()} · {m.admin_new()}</h1>

<form method="POST" use:enhance class="grid max-w-lg gap-4 rounded border bg-white p-4">
	<FormField label={m.admin_rule_pattern()}>
		<input
			data-testid="rule-pattern"
			name="pattern"
			required
			placeholder="acme.example"
			class="rounded border px-2 py-1 font-mono"
		/>
		<span class="text-xs text-neutral-500">{m.admin_rule_pattern_hint()}</span>
	</FormField>

	<FormField label={m.admin_rule_action()}>
		<select data-testid="rule-action" name="action" class="rounded border px-2 py-1">
			{#each ACCESS_RULE_ACTIONS as action (action)}
				<option value={action} selected={action === 'review'}
					>{ACTION_LABEL[action]?.() ?? action}</option
				>
			{/each}
		</select>
	</FormField>

	<fieldset class="grid gap-1">
		<legend class="text-sm font-medium">{m.admin_rule_tiers()}</legend>
		{#each SCOPE_TIERS as tier (tier)}
			<label class="flex items-center gap-2 text-sm">
				<input
					data-testid="rule-tier-{tier}"
					type="checkbox"
					name="tiers"
					value={tier}
					checked={tier === 'request'}
				/>
				{tier}
				{#if tier === 'nda'}
					<span class="text-neutral-500">{m.admin_rule_tier_nda_pending()}</span>
				{/if}
			</label>
		{/each}
		<span class="text-xs text-neutral-500">{m.admin_rule_tiers_hint()}</span>
	</fieldset>

	<FormField label={m.admin_priority()}>
		<input
			type="number"
			data-testid="rule-priority"
			name="priority"
			value="100"
			class="rounded border px-2 py-1"
		/>
		<span class="text-xs text-neutral-500">{m.admin_priority_hint()}</span>
	</FormField>

	<FormField label={m.admin_rule_label()}>
		<select
			data-testid="rule-required-label"
			name="requiredLabelId"
			class="rounded border px-2 py-1"
		>
			<option value="">{m.admin_rule_label_none()}</option>
			{#each data.labels as label (label.id)}
				<option value={label.id}>{label.key}</option>
			{/each}
		</select>
		<span class="text-xs text-neutral-500">{m.admin_rule_label_hint()}</span>
	</FormField>

	<FormField label={m.admin_note()}>
		<input data-testid="rule-note" name="note" class="rounded border px-2 py-1" />
	</FormField>

	{#if form?.field === 'pattern'}
		<p data-testid="error-pattern" class="text-sm text-red-700">{m.admin_error_pattern()}</p>
	{:else if form?.field}
		<p data-testid="error-rule" class="text-sm text-red-700">{m.admin_error_required()}</p>
	{/if}

	<button
		data-testid="rule-create"
		class="justify-self-start rounded bg-neutral-900 px-3 py-1.5 text-white">{m.admin_new()}</button
	>
</form>
