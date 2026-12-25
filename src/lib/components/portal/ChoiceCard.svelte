<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		name,
		value,
		checked = false,
		title,
		lang = null,
		description,
		compact = false,
		'data-testid': testid,
		'aria-describedby': describedBy,
		children
	}: {
		name: string;
		value: string;
		checked?: boolean;
		title: string;
		/** The language of the title and the description where it is not the page's. */
		lang?: string | null;
		description?: string;
		compact?: boolean;
		'data-testid'?: string;
		'aria-describedby'?: string;
		children?: Snippet;
	} = $props();
</script>

<label
	class="grid cursor-pointer grid-cols-[18px_minmax(0,1fr)] items-start gap-x-3.5 bg-panel px-4 has-[input:checked]:bg-accent-surface min-[640px]:grid-cols-[18px_minmax(0,1fr)_auto] {compact
		? 'gap-y-1 py-2'
		: 'gap-y-2 rounded-[var(--ui-radius)] border border-line-strong py-3.5 has-[input:checked]:border-accent'}"
>
	<input
		type="checkbox"
		{name}
		{value}
		defaultChecked={checked}
		data-testid={testid}
		aria-describedby={describedBy}
		class="mt-[3px] size-[18px] accent-accent"
	/>
	<span class="grid min-w-0 flex-1" lang={lang ?? undefined}>
		<span class="font-medium wrap-anywhere">{title}</span>
		{#if description}<span
				class="p-small text-ink-muted wrap-anywhere {compact ? 'line-clamp-1' : ''}"
			>
				{description}
			</span>{/if}
	</span>
	{#if children}<span
			class="col-start-2 justify-self-start min-[640px]:col-start-3 min-[640px]:row-start-1 min-[640px]:self-center"
		>
			{@render children()}
		</span>{/if}
</label>
