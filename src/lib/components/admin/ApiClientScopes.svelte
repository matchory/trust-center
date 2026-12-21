<script lang="ts">
	import { SCOPES, type Scope } from '#lib/scopes.ts';
	import { apiScopeLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The scope checkboxes of an API client, shared by the form that registers
	 * one and the form that edits it. Each scope is named in words, with its key
	 * beside it for whoever configures the client, and says what it grants in a
	 * sentence; the operations it covers, by their API titles, are behind a
	 * disclosure. A strong scope carries the second checkbox that is the only
	 * way to grant it.
	 */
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
		/** What `facts:write` can be limited to. */
		labels: readonly { id: string; key: string; description: string | null }[];
		selectedLabels?: readonly string[];
		/** Where labels are made, for the sentence shown while there are none. */
		labelsHref: string;
		error?: string | null;
	} = $props();
</script>

<!-- The publish confirmation and the labels follow their scope's checkbox by
     CSS (`:has`), not by script: they are revealed the moment the box is ticked,
     on the server's HTML too, and a form without JavaScript still offers them. -->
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
					checked={selected.includes(scope)}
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

	<!-- With no label defined, `facts:write` can report nothing: said, with the
	     way to make one, rather than leaving an empty field to wonder at. -->
	<fieldset class="hidden group-has-[[data-reveals=labels]:checked]/scopes:block">
		<legend class="mb-1 text-sm font-medium">{m.admin_token_labels()}</legend>
		<p class="mb-2 text-sm text-ink-muted">{m.admin_token_labels_hint()}</p>
		{#each labels as label (label.id)}
			<label class="mr-4 inline-flex items-center gap-2 text-sm">
				<input
					type="checkbox"
					name="labelIds"
					value={label.id}
					checked={selectedLabels.includes(label.id)}
					data-testid="api-client-label-{label.key}"
				/>
				<span>{label.description || label.key}</span>
				{#if label.description}
					<span class="font-mono text-xs text-ink-muted">{label.key}</span>
				{/if}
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
