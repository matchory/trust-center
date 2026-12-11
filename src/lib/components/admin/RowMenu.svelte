<script lang="ts">
	import { Ellipsis } from '@lucide/svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		testId,
		label = m.admin_row_actions(),
		children
	}: { testId: string; label?: string; children: import('svelte').Snippet } = $props();

	// One per instance, for `popovertarget` and the anchor's name.
	const id = $props.id();

	// Written through the CSSOM once the page runs, not as a `style` attribute:
	// the CSP's `style-src 'self'` refuses the attribute and does not govern the
	// CSSOM. Without JavaScript the menu keeps its implicit anchor (see below).
	const anchored = (property: 'anchor-name' | 'position-anchor') => (element: HTMLElement) => {
		element.style.setProperty(property, `--row-menu-${id}`);
	};
</script>

<!-- A4's `…` row menu, as a popover rather than a `<details>`.

     A `<details>` panel is positioned inside the table, and `DataTable`'s card
     scrolls horizontally — which makes it clip vertically too, so the last row's
     menu opened into a scrollbar. A popover renders in the top layer, past any
     clipping, and the browser gives it what a menu needs without script: the
     button toggles it and reports it expanded, Escape and a click elsewhere
     close it, Tab moves from the button into it, and focus comes back when it
     closes. It still opens without JavaScript.

     Placed by CSS anchor positioning under the button's right edge, flipping
     above it near the bottom of the window. The anchor is named explicitly,
     once per instance, because a browser can support `position-area` without
     the popover's implicit anchor to its invoker, and there the menu was put in
     the window's corner. One shared name would resolve every menu to the last
     button on the page. Only where `position-area` is supported: elsewhere
     clearing the popover's insets and margin would pin it to the window's
     corner, so a browser without anchor positioning keeps its default centred
     placement. The items are ordinary links and form buttons, so this is a
     disclosure, not an ARIA `menu`: a `role="menu"` would promise arrow-key
     handling that nothing here implements. -->
<button
	type="button"
	popovertarget="{id}-menu"
	{@attach anchored('anchor-name')}
	data-testid={testId}
	class="inline-grid size-8 cursor-pointer place-items-center rounded-lg text-ink-muted
		hover:bg-panel-muted hover:text-ink"
>
	<Ellipsis size={16} aria-hidden="true" />
	<span class="sr-only">{label}</span>
</button>
<div
	id="{id}-menu"
	popover="auto"
	{@attach anchored('position-anchor')}
	class="min-w-44 gap-0.5 rounded-lg border border-line bg-panel p-1 text-left text-sm text-ink
		shadow-sm open:grid supports-[position-area:bottom]:inset-auto
		supports-[position-area:bottom]:m-0 supports-[position-area:bottom]:mt-1
		supports-[position-area:bottom]:[position-area:bottom_span-left]
		supports-[position-area:bottom]:[position-try-fallbacks:flip-block]
		[&>*]:rounded-md [&>*]:px-3 [&>*]:py-2 [&>*:hover]:bg-panel-muted"
>
	{@render children()}
</div>
