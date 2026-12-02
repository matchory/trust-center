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
		/** Visually hidden, but it names the table and its scroll region. */
		caption: string;
		/**
		 * `hidden` keeps a header for a screen reader where a sighted reader needs
		 * none (the action column). `align` sets the header only; the caller's
		 * cells in that column align themselves.
		 */
		columns: { key: string; label: string; hidden?: boolean; align?: 'end' }[];
		/** The `<tr>` rows. Cell rhythm and row hover are applied from here. */
		children: Snippet;
	} & HTMLAttributes<HTMLDivElement> = $props();
</script>

<!-- The wrapper scrolls instead of the page when a narrow screen cannot fit
     the table (WCAG 1.4.10). A scroll region must be reachable by keyboard to
     be scrollable without a pointer, and a focusable region needs a name. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	{...rest}
	role="region"
	aria-label={caption}
	tabindex="0"
	class="p-card overflow-x-auto bg-panel{className ? ` ${className}` : ''}"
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
							: 'text-left'}"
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
