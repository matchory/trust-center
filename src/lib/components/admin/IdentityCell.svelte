<script lang="ts">
	import Avatar from '#lib/components/ui/Avatar.svelte';

	let {
		primary,
		secondary = null,
		name = null,
		email = null,
		href = null,
		avatar = true
	}: {
		primary: string;
		secondary?: string | null;
		name?: string | null;
		email?: string | null;
		href?: string | null;
		avatar?: boolean;
	} = $props();
</script>

<!-- A person in a table row, as A1 and A2 draw one: who on the first line, where
     they are from on the second. A cell's content rather than a `DataTable`
     option, because columns already take a snippet and an avatar is just what
     this one renders. A least width, because truncated text asks a table for
     none and a long word in any other column squeezed the person to an initial. -->
<span class="flex min-w-44 lg:min-w-60 items-center gap-3">
	{#if avatar}<Avatar {name} email={email ?? primary} />{/if}
	<span class="grid min-w-0">
		{#if href}
			<a {href} class="truncate font-medium text-ink hover:text-accent hover:underline">
				{primary}
			</a>
		{:else}
			<span class="truncate font-medium text-ink">{primary}</span>
		{/if}
		{#if secondary}<span class="truncate text-sm text-ink-muted">{secondary}</span>{/if}
	</span>
</span>
