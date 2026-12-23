<script lang="ts">
	let {
		title,
		description = null,
		size = 'md',
		lead = null,
		subtitle = null,
		actions = null
	}: {
		title: string;
		description?: string | null;
		size?: 'md' | 'lg';
		lead?: import('svelte').Snippet | null;
		subtitle?: import('svelte').Snippet | null;
		actions?: import('svelte').Snippet | null;
	} = $props();
</script>

<header class="mb-8 flex flex-wrap items-start gap-3">
	{#if lead}{@render lead()}{/if}
	<!-- No hyphens in an address or a domain, where one would read as part of it. -->
	<div class="grid min-w-0 grow basis-60 gap-1">
		<h1
			class="{/[@.]/.test(title) ? '' : 'hyphens-auto'} {size === 'lg'
				? 'text-3xl font-semibold tracking-tight wrap-anywhere text-ink'
				: 'text-2xl wrap-anywhere text-ink'}"
		>
			{title}
		</h1>
		{#if subtitle}
			<p class="max-w-prose text-base font-light wrap-anywhere text-ink-muted">
				{@render subtitle()}
			</p>
		{:else if description}
			<p class="max-w-prose text-base font-light wrap-anywhere text-ink-muted">
				{description}
			</p>
		{/if}
	</div>

	{#if actions}<div class="flex w-full flex-wrap items-center gap-2 sm:w-auto">
			{@render actions()}
		</div>{/if}
</header>
