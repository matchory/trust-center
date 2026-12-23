<script lang="ts">
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import { m } from '#lib/paraglide/messages.js';

	let {
		testId,
		label = m.admin_row_actions(),
		children
	}: { testId: string; label?: string; children: import('svelte').Snippet } = $props();

	const id = $props.id();

	// Through the CSSOM: the CSP's `style-src 'self'` refuses a `style` attribute.
	const anchored = (property: 'anchor-name' | 'position-anchor') => (element: HTMLElement) => {
		element.style.setProperty(property, `--row-menu-${id}`);
	};
</script>

<!-- A popover, not a <details>, which the table's scroll container would clip. The anchor is
     named because some browsers support `position-area` but not a popover's implicit anchor. -->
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
