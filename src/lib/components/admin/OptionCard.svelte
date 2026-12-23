<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLInputAttributes } from 'svelte/elements';

	let {
		type = 'checkbox',
		checked = false,
		title,
		hint = null,
		children,
		...rest
	}: Omit<HTMLInputAttributes, 'type' | 'checked' | 'class' | 'title'> & {
		type?: 'checkbox' | 'radio';
		checked?: boolean;
		title: string;
		hint?: string | null;
		children?: Snippet;
	} = $props();
</script>

<label
	class="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-panel px-3 py-2.5 hover:bg-panel-muted has-checked:border-accent has-checked:ring-1 has-checked:ring-accent has-disabled:cursor-default has-disabled:bg-panel-muted has-disabled:text-ink-muted"
>
	<input {...rest} {type} defaultChecked={checked} class="mt-1 shrink-0" />
	<span class="grid min-w-0 gap-1">
		<span class="font-medium wrap-break-word hyphens-auto">{title}</span>
		{#if hint}<span class="text-sm text-ink-muted">{hint}</span>{/if}
		{#if children}<span class="flex flex-wrap gap-1.5">{@render children()}</span>{/if}
	</span>
</label>
