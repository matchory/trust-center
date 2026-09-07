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
			<p class="max-w-prose text-ink-muted {size === 'lg' ? 'text-base' : 'text-sm'}">
				{description}
			</p>
		{/if}
	</div>

	{#if actions}<div class="ml-auto flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
</header>
