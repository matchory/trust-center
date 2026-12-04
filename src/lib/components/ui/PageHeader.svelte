<script lang="ts">
	let {
		title,
		description = null,
		back = null,
		size = 'md',
		actions = null
	}: {
		title: string;
		description?: string | null;
		back?: { href: string; label: string } | null;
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

<header class="mb-6 flex flex-wrap items-start gap-3">
	<div class="grid gap-1">
		{#if back}
			<a href={back.href} class="text-sm text-accent underline underline-offset-4">{back.label}</a>
		{/if}
		<h1
			class={size === 'lg'
				? 'text-3xl font-semibold tracking-tight text-ink'
				: 'text-xl font-semibold text-ink'}
		>
			{title}
		</h1>
		{#if description}
			<!-- A10's ladder puts a page description at 13.5/300, and `--text-base`
			     is 0.84375rem = 13.5px — so `text-base font-light` at both sizes,
			     not `text-sm`, which is the 12.5px table-cell step.
			     `font-light` here rather than `--text-base--font-weight: 300` on
			     the token: the portal's body copy reads `text-base` too, and
			     phase 1 removed that declaration precisely so public prose would
			     not render at 300 (`TYPE-DESCRIPTION-WEIGHT`). -->
			<p class="max-w-prose text-base font-light text-ink-muted">
				{description}
			</p>
		{/if}
	</div>

	{#if actions}<div class="ml-auto flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
</header>
