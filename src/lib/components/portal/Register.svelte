<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		caption,
		columns,
		fixed = false,
		class: className = '',
		children,
		...rest
	}: {
		/** Visually hidden, but it names the table and its scroll region. */
		caption: string;
		/**
		 * `hidden` keeps a header for a screen reader where a sighted reader needs
		 * none (the action column). `align` sets the header only; the caller's
		 * cells in that column align themselves. `class` goes on the header, for
		 * a column the caller shows only from some width up; its cells carry the
		 * same class.
		 */
		columns: { key: string; label: string; hidden?: boolean; align?: 'end'; class?: string }[];
		/**
		 * Holds the columns to the widths their classes give, from where the page
		 * has its full width: without it one long title moves every column of its
		 * table, and registers under one another stop lining up.
		 */
		fixed?: boolean;
		/** The `<tr>` rows. Cell rhythm is applied from here. */
		children: Snippet;
	} & HTMLAttributes<HTMLDivElement> = $props();

	// A tab stop only while the table is wider than its box: a register that
	// fits has nothing to scroll, and three of them on one page were three
	// empty stops. True until measured, so without script, where nothing can
	// measure, a narrow screen's register stays reachable from the keyboard.
	let region = $state<HTMLDivElement>();
	let scrolls = $state(true);

	onMount(() => {
		const measure = () => {
			if (region) scrolls = region.scrollWidth > region.clientWidth;
		};
		measure();
		const observer = new ResizeObserver(measure);
		if (region) {
			observer.observe(region);
			// The table too: its width changes with its content and fonts, not
			// only with the box around it.
			if (region.firstElementChild) observer.observe(region.firstElementChild);
		}
		return () => observer.disconnect();
	});
</script>

<!-- The wrapper scrolls instead of the page when a narrow screen cannot fit
     the table (WCAG 1.4.10). A scroll region must be reachable by keyboard to
     be scrollable without a pointer, and a focusable region needs a name. No
     row hover: no row is a link, and a highlight would promise one.
     `relative` makes it the containing block of the hidden header's
     absolutely positioned text, which otherwise escapes the scroll clip and
     widens the whole page at 390px. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	{...rest}
	bind:this={region}
	role="region"
	aria-label={caption}
	tabindex={scrolls ? 0 : undefined}
	class="p-card p-register relative overflow-x-auto bg-panel{className ? ` ${className}` : ''}"
>
	<table class="w-full border-collapse{fixed ? ' min-[1120px]:table-fixed' : ''}">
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
			class="[&_td]:border-b [&_td]:border-line [&_td]:px-5 [&_td]:py-4 [&_td]:align-middle [&_tr:last-child_td]:border-b-0"
		>
			{@render children()}
		</tbody>
	</table>
</div>
