<script lang="ts">
	import { apiScopeLabel } from '#lib/admin/words.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { Scope } from '#lib/scopes.ts';

	let {
		title,
		scopes,
		coverage
	}: {
		title: string;
		scopes: readonly Scope[];
		coverage: Record<Scope, { summary: string; operations: string[] }>;
	} = $props();
</script>

<details class="text-sm" data-testid="api-client-scope-details">
	<summary class="w-fit cursor-pointer text-accent">{title}</summary>
	<dl class="mt-3 grid gap-4">
		{#each scopes as scope (scope)}
			{@const { summary, operations } = coverage[scope]}
			<div class="grid gap-1">
				<dt class="flex flex-wrap items-baseline gap-x-2">
					<span class="font-medium text-ink">{apiScopeLabel(scope)}</span>
					<span class="font-mono text-xs text-ink-muted">{scope}</span>
				</dt>
				<dd class="max-w-prose text-ink-muted" data-testid="api-client-scope-summary-{scope}">
					{summary}
				</dd>
				{#if operations.length > 0}
					<dd class="text-ink-muted">
						<details>
							<summary class="w-fit cursor-pointer">
								{m.admin_api_client_scope_operations({ count: operations.length })}
							</summary>
							<p class="mt-1 max-w-prose">{operations.join(', ')}</p>
						</details>
					</dd>
				{/if}
			</div>
		{/each}
	</dl>
</details>
