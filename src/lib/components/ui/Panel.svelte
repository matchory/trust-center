<script lang="ts">
	import Badge from './Badge.svelte';

	let {
		title = null,
		description = null,
		actions = null,
		count = null,
		flush = false,
		children
	}: {
		title?: string | null;
		description?: string | null;
		actions?: import('svelte').Snippet | null;
		count?: number | null;
		flush?: boolean;
		children: import('svelte').Snippet;
	} = $props();
</script>

<section class="rounded-xl border border-line bg-panel">
	{#if title || actions}
		<header class="flex flex-wrap items-start gap-3 border-b border-line px-5 py-4">
			<div class="grid gap-0.5">
				{#if title}
					<div class="flex items-center gap-2">
						<h2 class="text-lg text-ink">{title}</h2>
						{#if count !== null}<Badge>{count}</Badge>{/if}
					</div>
				{/if}
				{#if description}
					<p class="text-base font-light text-ink-muted">{description}</p>
				{/if}
			</div>
			{#if actions}<div class="ml-auto flex items-center gap-2">{@render actions()}</div>{/if}
		</header>
	{/if}

	<div class={flush ? '' : 'p-5'}>{@render children()}</div>
</section>
