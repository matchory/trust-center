<script lang="ts">
	import { apiScopeHint, apiScopeLabel } from '#lib/admin/words.ts';
	import ApiScopeDetails from '#lib/components/admin/ApiScopeDetails.svelte';
	import OptionCard from '#lib/components/admin/OptionCard.svelte';
	import { SCOPES, type Scope } from '#lib/scopes.ts';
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

	// The scope that asks for more comes last in its group, right above what it asks for.
	const GROUP: Record<Scope, 'content' | 'data'> = {
		'content:read': 'content',
		'content:write': 'content',
		'content:publish': 'content',
		'activity:read': 'data',
		'insights:read': 'data',
		'facts:write': 'data'
	};
	const inGroup = (group: 'content' | 'data') =>
		(Object.keys(GROUP) as Scope[]).filter((scope) => GROUP[scope] === group);

	const reveals = (scope: Scope) => {
		if (scope === 'facts:write') return 'labels';
		// Only granting it is confirmed: the server asks nothing of a client that holds it.
		return scope === 'content:publish' && !selected.includes(scope) ? 'strong' : undefined;
	};

	const LEGEND = 'mb-2 text-sm font-medium text-ink-muted';
	const FOLLOW_UP = 'mt-3 rounded-lg border border-line bg-panel-muted p-4';
</script>

{#snippet cards(group: 'content' | 'data')}
	<div class="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
		{#each inGroup(group) as scope (scope)}
			<OptionCard
				name="scopes"
				value={scope}
				checked={selected.includes(scope)}
				title={apiScopeLabel(scope)}
				hint={apiScopeHint(scope)}
				data-testid="api-client-scope-{scope}"
				data-reveals={reveals(scope)}
			/>
		{/each}
	</div>
{/snippet}

<!-- Revealed by CSS (`:has`), so it works without JavaScript. -->
<div class="group/scopes grid gap-6">
	<fieldset>
		<legend class={LEGEND}>{m.admin_api_client_group_content()}</legend>
		{@render cards('content')}
		<div class="hidden group-has-[[data-reveals=strong]:checked]/scopes:block {FOLLOW_UP}">
			<label class="flex items-start gap-3 text-sm">
				<input
					data-testid="api-client-strong-confirm"
					type="checkbox"
					name="confirmStrong"
					class="mt-0.5 shrink-0"
				/>
				<span>{m.admin_api_client_strong_confirm()}</span>
			</label>
			{#if error}
				<p data-testid="error-scopes" class="mt-2 text-sm text-danger">{error}</p>
			{/if}
		</div>
	</fieldset>

	<fieldset>
		<legend class={LEGEND}>{m.admin_api_client_group_data()}</legend>
		{@render cards('data')}
		<fieldset class="hidden group-has-[[data-reveals=labels]:checked]/scopes:block {FOLLOW_UP}">
			<legend class="sr-only">{m.admin_token_labels()}</legend>
			<p class="mb-2 text-sm font-medium" aria-hidden="true">{m.admin_token_labels()}</p>
			<div class="flex flex-wrap gap-x-5 gap-y-2">
				{#each labels as label (label.id)}
					<label class="inline-flex items-center gap-2 text-sm">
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
			</div>
		</fieldset>
	</fieldset>

	<ApiScopeDetails title={m.admin_api_client_access_each()} scopes={SCOPES} {coverage} />
</div>
