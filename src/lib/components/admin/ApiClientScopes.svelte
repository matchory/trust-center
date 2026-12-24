<script lang="ts">
	import { SCOPES, type Scope } from '#lib/scopes.ts';
	import { apiScopeLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		coverage,
		selected = [],
		labels,
		selectedLabels = [],
		labelsHref,
		error = null
	}: {
		coverage: Record<Scope, { summary: string; operations: string[] }>;
		selected?: readonly Scope[];
		labels: readonly { id: string; key: string; name: string }[];
		selectedLabels?: readonly string[];
		labelsHref: string;
		error?: string | null;
	} = $props();
</script>

<!-- Revealed by CSS (`:has`), so it works without JavaScript. -->
<fieldset class="group/scopes grid gap-3">
	<legend class="text-sm font-medium">{m.admin_api_client_scopes()}</legend>
	{#each SCOPES as scope (scope)}
		<div class="grid gap-1">
			<label class="flex flex-wrap items-center gap-x-2 text-sm">
				<input
					data-testid="api-client-scope-{scope}"
					type="checkbox"
					name="scopes"
					value={scope}
					defaultChecked={selected.includes(scope)}
					data-reveals={scope === 'content:publish'
						? 'strong'
						: scope === 'facts:write'
							? 'labels'
							: undefined}
				/>
				<span class="font-medium">{apiScopeLabel(scope)}</span>
				<span class="font-mono text-xs text-ink-muted">{scope}</span>
			</label>
			<p class="pl-6 text-sm text-ink-muted" data-testid="api-client-scope-summary-{scope}">
				{coverage[scope].summary}
			</p>
			{#if coverage[scope].operations.length > 0}
				<details class="pl-6 text-sm">
					<summary class="cursor-pointer text-ink-muted">
						{m.admin_api_client_scope_operations({ count: coverage[scope].operations.length })}
					</summary>
					<p class="mt-1 text-ink-muted">{coverage[scope].operations.join(', ')}</p>
				</details>
			{/if}
		</div>
	{/each}
	<span class="text-sm text-ink-muted">{m.admin_api_client_scopes_hint()}</span>

	<label
		class="hidden items-start gap-2 text-sm group-has-[[data-reveals=strong]:checked]/scopes:flex"
	>
		<input data-testid="api-client-strong-confirm" type="checkbox" name="confirmStrong" />
		<span>{m.admin_api_client_strong_confirm()}</span>
	</label>

	<fieldset class="hidden group-has-[[data-reveals=labels]:checked]/scopes:block">
		<legend class="mb-1 text-sm font-medium">{m.admin_token_labels()}</legend>
		<p class="mb-2 text-sm text-ink-muted">{m.admin_token_labels_hint()}</p>
		{#each labels as label (label.id)}
			<label class="mr-4 inline-flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="labelIds"
					value={label.id}
					defaultChecked={selectedLabels.includes(label.id)}
					data-testid="api-client-label-{label.key}"
				/>
				<span>{label.name}</span>
				<span class="font-mono text-xs text-ink-muted">{label.key}</span>
			</label>
		{:else}
			<p class="text-sm text-ink-muted" data-testid="api-client-labels-empty">
				{m.admin_api_client_labels_empty()}
				<a href={labelsHref} class="text-accent underline underline-offset-4">
					{m.admin_api_client_labels_create()}
				</a>
			</p>
		{/each}
	</fieldset>

	{#if error}
		<span data-testid="error-scopes" class="text-sm text-danger">{error}</span>
	{/if}
</fieldset>
