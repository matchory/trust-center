<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		caption,
		captionLang,
		columns,
		fixed = false,
		class: className = '',
		children,
		...rest
	}: {
		caption: string;
		captionLang?: string;
		columns: { key: string; label: string; hidden?: boolean; align?: 'end'; class?: string }[];
		fixed?: boolean;
		children: Snippet;
	} & HTMLAttributes<HTMLDivElement> = $props();

	// A tab stop only while it scrolls; true until measured, for no JavaScript.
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
			if (region.firstElementChild) observer.observe(region.firstElementChild);
		}
		return () => observer.disconnect();
	});
</script>

<!-- `relative` contains the visually hidden header, which otherwise widens the page. -->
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
		<caption lang={captionLang} class="sr-only">{caption}</caption>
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
