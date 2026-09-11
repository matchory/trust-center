<script lang="ts">
	let {
		title = null,
		description = null,
		actions = null,
		flush = false,
		children
	}: {
		title?: string | null;
		description?: string | null;
		actions?: import('svelte').Snippet | null;
		/**
		 * Drops the body padding, for a card whose content is a divided list —
		 * every portal list page is one, and the row separators have to reach the
		 * panel's edges or the card reads as a list floating inside a box. The
		 * padding then belongs to the rows, which is where their hover tint and
		 * their separators already are. Default `false`, so the 27 admin call
		 * sites are untouched.
		 */
		flush?: boolean;
		children: import('svelte').Snippet;
	} = $props();
</script>

<section class="rounded-md border border-line bg-panel">
	{#if title || actions}
		<header class="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3">
			<div class="grid gap-0.5">
				{#if title}<h2 class="text-lg text-ink">{title}</h2>{/if}
				{#if description}
					<!-- 13.5/300, as `PageHeader`'s description — A10's ladder. -->
					<p class="text-base font-light text-ink-muted">{description}</p>
				{/if}
			</div>
			{#if actions}<div class="ml-auto flex items-center gap-2">{@render actions()}</div>{/if}
		</header>
	{/if}

	<div class={flush ? '' : 'p-4'}>{@render children()}</div>
</section>
