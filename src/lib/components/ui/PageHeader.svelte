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
		size?: 'md' | 'lg';
		actions?: import('svelte').Snippet | null;
	} = $props();
</script>

<header class="mb-8 flex flex-wrap items-start gap-3">
	<div class="grid gap-1">
		{#if back}
			<a href={back.href} class="text-sm text-accent underline underline-offset-4">{back.label}</a>
		{/if}
		<h1
			class={size === 'lg' ? 'text-3xl font-semibold tracking-tight text-ink' : 'text-2xl text-ink'}
		>
			{title}
		</h1>
		{#if description}
			<p class="max-w-prose text-base font-light text-ink-muted">
				{description}
			</p>
		{/if}
	</div>

	{#if actions}<div class="ml-auto flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
</header>
