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
		/**
		 * A count beside the title, as A1 draws on "Needs attention". Optional and
		 * null by default, so the 27 existing call sites render identically.
		 *
		 * A number rather than a snippet because the only thing a panel header
		 * counts is how many of the things below it there are — a snippet would
		 * invite a second badge saying something else, which is what the `actions`
		 * slot is already for.
		 */
		count?: number | null;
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
					<!-- 13.5/300, as `PageHeader`'s description — A10's ladder. -->
					<p class="text-base font-light text-ink-muted">{description}</p>
				{/if}
			</div>
			{#if actions}<div class="ml-auto flex items-center gap-2">{@render actions()}</div>{/if}
		</header>
	{/if}

	<div class={flush ? '' : 'p-5'}>{@render children()}</div>
</section>
