<script lang="ts">
	import { SCOPES, STRONG_SCOPES, type Scope } from '#lib/scopes.ts';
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
		error = null
	}: {
		coverage: Record<Scope, string[]>;
		selected?: readonly Scope[];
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
				{coverage[scope].join(', ') || m.admin_api_client_scope_nothing()}
			</p>
		</div>
	{/each}
	<span class="text-sm text-ink-muted">{m.admin_api_client_scopes_hint()}</span>

	{#if STRONG_SCOPES.length > 0}
		<label class="flex items-start gap-2 text-sm">
			<input data-testid="api-client-strong-confirm" type="checkbox" name="confirmStrong" />
			<span>{m.admin_api_client_strong_confirm()}</span>
		</label>
	{/if}

	{#if error}
		<span data-testid="error-scopes" class="text-sm text-danger">{error}</span>
	{/if}
</fieldset>
