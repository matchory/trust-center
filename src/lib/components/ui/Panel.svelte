<script lang="ts">
	let {
		title = null,
		description = null,
		actions = null,
		children
	}: {
		title?: string | null;
		description?: string | null;
		actions?: import('svelte').Snippet | null;
		children: import('svelte').Snippet;
	} = $props();
</script>

<section class="rounded-md border border-line bg-panel">
	{#if title || actions}
		<header class="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3">
			<div class="grid gap-0.5">
				{#if title}<h2 class="text-[15px] font-semibold text-ink">{title}</h2>{/if}
				{#if description}<p class="text-sm text-ink-muted">{description}</p>{/if}
			</div>
			{#if actions}<div class="ml-auto flex items-center gap-2">{@render actions()}</div>{/if}
		</header>
	{/if}

	<div class="p-4">{@render children()}</div>
</section>
