<script lang="ts">
	import { SCOPES, type Scope } from '#lib/scopes.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The scope checkboxes of an API client, shared by the form that registers
	 * one and the form that edits it. Each scope lists the operations it covers,
	 * so the box says what it grants, and a strong scope carries the second
	 * checkbox that is the only way to grant it.
	 */
	let {
		coverage,
		selected = [],
		labels,
		selectedLabels = [],
		error = null
	}: {
		coverage: Record<Scope, string>;
		selected?: readonly Scope[];
		/** What `facts:write` can be limited to. */
		labels: readonly { id: string; key: string; name: string }[];
		selectedLabels?: readonly string[];
		error?: string | null;
	} = $props();
</script>

<fieldset class="grid gap-3">
	<legend class="text-sm font-medium">{m.admin_api_client_scopes()}</legend>
	{#each SCOPES as scope (scope)}
		<div class="grid gap-1">
			<label class="flex items-center gap-2 text-sm">
				<input
					data-testid="api-client-scope-{scope}"
					type="checkbox"
					name="scopes"
					value={scope}
					checked={selected.includes(scope)}
				/>
				<span class="font-mono">{scope}</span>
			</label>
			<p class="pl-6 text-sm text-ink-muted">
				{coverage[scope] || m.admin_api_client_scope_nothing()}
			</p>
		</div>
	{/each}
	<span class="text-sm text-ink-muted">{m.admin_api_client_scopes_hint()}</span>

	<label class="flex items-start gap-2 text-sm">
		<input data-testid="api-client-strong-confirm" type="checkbox" name="confirmStrong" />
		<span>{m.admin_api_client_strong_confirm()}</span>
	</label>

	<!-- Shown even with no label defined: without one, `facts:write` can report
	     nothing, and a missing field would hide why. -->
	<fieldset>
		<legend class="mb-1 text-sm font-medium">{m.admin_token_labels()}</legend>
		<p class="mb-2 text-sm text-ink-muted">{m.admin_token_labels_hint()}</p>
		{#each labels as label (label.id)}
			<label class="mr-4 inline-flex items-center gap-2">
				<input
					type="checkbox"
					name="labelIds"
					value={label.id}
					checked={selectedLabels.includes(label.id)}
					data-testid="api-client-label-{label.key}"
				/>
				<span>{label.name}</span>
				<span class="font-mono text-sm text-ink-muted">{label.key}</span>
			</label>
		{:else}
			<p class="text-sm text-ink-muted">{m.admin_api_client_labels_empty()}</p>
		{/each}
	</fieldset>

	{#if error}
		<span data-testid="error-scopes" class="text-sm text-danger">{error}</span>
	{/if}
</fieldset>
