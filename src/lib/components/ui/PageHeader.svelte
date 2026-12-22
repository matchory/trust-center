<script lang="ts">
	let {
		title,
		description = null,
		size = 'md',
		actions = null
	}: {
		title: string;
		description?: string | null;
		/**
		 * `lg` is the public portal's scale, which the admin console's is not:
		 * the portal replaced a 30px `SectionHeading` with this component, and a
		 * trust centre's landing page carrying a 20px title reads as a settings
		 * screen. One prop rather than two components; `md` is unchanged, so
		 * every admin call site keeps the size it has.
		 */
		size?: 'md' | 'lg';
		actions?: import('svelte').Snippet | null;
	} = $props();
</script>

<header class="mb-8 flex flex-wrap items-start gap-3">
	<div class="grid gap-1">
		<h1
			class={size === 'lg' ? 'text-3xl font-semibold tracking-tight text-ink' : 'text-2xl text-ink'}
		>
			{title}
		</h1>
		{#if description}
			<!-- A10's ladder puts a page description at the body step in 300 —
			     so `text-base font-light` at both sizes, not `text-sm`, which is
			     the table-cell step.
			     `font-light` here rather than `--text-base--font-weight: 300` on
			     the token: the portal's body copy reads `text-base` too, and
			     phase 1 removed that declaration precisely so public prose would
			     not render at 300 (`TYPE-DESCRIPTION-WEIGHT`). -->
			<p class="max-w-prose text-base font-light text-ink-muted">
				{description}
			</p>
		{/if}
	</div>

	<!-- On a phone the actions take a row of their own, starting where the title
	     starts: pushed right with `ml-auto` they wrapped to the next line and sat
	     indented under it, the first button flush with nothing. -->
	{#if actions}<div class="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
			{@render actions()}
		</div>{/if}
</header>
