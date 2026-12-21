<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';

	/**
	 * A10's pill group. **Links carrying a query parameter, not client state**
	 * (spec §6.2): a filtered view is then shareable, survives a reload, and
	 * renders without JavaScript.
	 *
	 * Counts arrive from the server for the same reason. Client-side faceted
	 * counts exist only once JS has run, and the mockups draw these numbers as
	 * part of the page.
	 *
	 * `href` is built by the caller with `localizePath`, never `resolve` — the
	 * locale prefix is stripped by `hooks.ts`'s reroute, so a prefixed path is
	 * not a route id.
	 */
	// `class` is pulled out of the rest props on purpose — see `Input.svelte`:
	// a literal `class=` written after `{...rest}` wins over a caller's, so
	// spreading and then setting the attribute would silently discard it.
	let {
		segments,
		active,
		testIdPrefix = 'segment',
		class: className = '',
		...rest
	}: {
		segments: readonly { value: string; label: string; count?: number | null; href: string }[];
		active: string;
		/**
		 * Composed into each pill's test id, exactly as `DataTable` composes its
		 * rows and its search box. Unprefixed ids collide the moment a screen
		 * carries two filtered lists — which A1's Overview does, embedding a table
		 * beside the page's own.
		 */
		testIdPrefix?: string;
	} & HTMLAttributes<HTMLDivElement> = $props();
</script>

<!-- `h-9`, the height of the search field and the buttons it sits in a row
     with (DataTable's bar); the pills fill it rather than setting their own.
     `max-w-full` and its own scroll: on a phone a group wider than the page
     scrolls inside its border instead of pushing the whole page sideways. The
     scroller clips what lies outside it, so a pill's focus ring is drawn
     inside the pill rather than around it, in the selected pill's ink where
     the accent ring would vanish into its accent ground. -->
<div
	{...rest}
	class="inline-flex h-9 max-w-full items-stretch gap-1 overflow-x-auto rounded-full border border-line bg-panel p-0.5{className
		? ` ${className}`
		: ''}"
>
	{#each segments as segment (segment.value)}
		{@const selected = segment.value === active}
		<a
			href={segment.href}
			data-testid="{testIdPrefix}-{segment.value}"
			aria-current={selected ? 'true' : undefined}
			class="flex items-center gap-1.5 rounded-full px-3.5 text-base font-medium whitespace-nowrap focus-visible:outline-offset-[-4px]
				{selected
				? 'bg-accent text-accent-ink focus-visible:outline-accent-ink'
				: 'text-ink-muted hover:bg-panel-muted'}"
		>
			{segment.label}
			{#if segment.count !== null && segment.count !== undefined}
				<!-- `text-ink-muted`, not `-faint`: the palette guard reserves `-faint`
				     for `placeholder:`/`disabled:` because it fails 4.5:1, and a count
				     is information, not decoration.

				     The selected pill carries `text-accent-ink` at full opacity for the
				     same reason. `/80` measures 4.00:1 against the light `--ui-accent`
				     (#1f7a5a) — below the 4.5:1 the contrast suite pins for every other
				     accent pair, and the unselected pill draws its count in the label's
				     own colour anyway, so nothing is lost by matching it. -->
				<span class="tabular {selected ? 'text-accent-ink' : 'text-ink-muted'}">
					{segment.count}
				</span>
			{/if}
		</a>
	{/each}
</div>
