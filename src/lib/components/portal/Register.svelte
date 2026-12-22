<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		caption,
		columns,
		class: className = '',
		children,
		...rest
	}: {
		caption: string;
		columns: { key: string; label: string; hidden?: boolean; align?: 'end'; class?: string }[];
		children: Snippet;
	} & HTMLAttributes<HTMLDivElement> = $props();
</script>

<!-- `relative` contains the visually hidden header, which otherwise widens the page. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	{...rest}
	role="region"
	aria-label={caption}
	tabindex="0"
	class="p-card p-register relative overflow-x-auto bg-panel{className ? ` ${className}` : ''}"
>
	<table class="w-full border-collapse">
		<caption class="sr-only">{caption}</caption>
		<thead>
			<tr>
				{#each columns as column (column.key)}
					<th
						scope="col"
						class="p-th border-b border-line bg-panel-muted/60 px-5 py-3 text-ink-muted {column.align ===
						'end'
							? 'text-right'
							: 'text-left'}{column.class ? ` ${column.class}` : ''}"
					>
						{#if column.hidden}<span class="sr-only">{column.label}</span>{:else}{column.label}{/if}
					</th>
				{/each}
			</tr>
		</thead>
		<tbody
			class="[&_td]:border-b [&_td]:border-line [&_td]:px-5 [&_td]:py-4 [&_td]:align-middle [&_tr:hover]:bg-accent-surface [&_tr:last-child_td]:border-b-0"
		>
			{@render children()}
		</tbody>
	</table>
</div>
