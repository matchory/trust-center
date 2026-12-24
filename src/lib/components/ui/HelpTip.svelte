<script lang="ts" module>
	import type { Snippet } from 'svelte';

	export type Help = {
		title: string;
		/** Each line of a text is a paragraph; a snippet is for lists, links and emphasis. */
		body: string | Snippet;
		'data-testid'?: string;
	};
</script>

<script lang="ts">
	import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
	import { anchored } from '#lib/anchored.ts';

	let {
		about,
		title,
		body,
		'data-testid': testId
	}: Help & {
		/** What the help belongs to, since a page can hold several with one title. */
		about: string;
	} = $props();

	const id = $props.id();
	const OPEN_AFTER = 120;
	const CLOSE_AFTER = 200;

	let trigger: HTMLButtonElement | undefined = $state();
	let panel: HTMLElement | undefined = $state();
	let pinned = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const isOpen = () => panel?.matches(':popover-open') ?? false;

	function enter(event: PointerEvent) {
		if (event.pointerType !== 'mouse') return;
		clearTimeout(timer);
		if (!isOpen()) timer = setTimeout(() => panel?.showPopover({ source: trigger }), OPEN_AFTER);
	}

	function leave(event: PointerEvent) {
		if (event.pointerType !== 'mouse') return;
		clearTimeout(timer);
		if (!pinned) timer = setTimeout(() => panel?.hidePopover(), CLOSE_AFTER);
	}

	function toggle(event: MouseEvent) {
		// `popovertarget` alone would close what hovering has just opened.
		event.preventDefault();
		clearTimeout(timer);
		if (isOpen() && pinned) {
			panel?.hidePopover();
			return;
		}
		pinned = true;
		if (!isOpen()) panel?.showPopover({ source: trigger });
	}

	$effect(() => () => clearTimeout(timer));
</script>

<button
	bind:this={trigger}
	type="button"
	popovertarget="{id}-help"
	aria-label="{about}: {title}"
	{@attach anchored('anchor-name', `help-${id}`)}
	onpointerenter={enter}
	onpointerleave={leave}
	onclick={toggle}
	data-testid={testId}
	class="inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-ink-muted
		hover:text-ink"
>
	<CircleQuestionMark size={16} aria-hidden="true" />
</button>
<div
	bind:this={panel}
	id="{id}-help"
	popover="auto"
	role="note"
	{@attach anchored('position-anchor', `help-${id}`)}
	onpointerenter={enter}
	onpointerleave={leave}
	ontoggle={(event) => {
		if (event.newState === 'closed') pinned = false;
	}}
	data-testid={testId && `${testId}-panel`}
	class="w-80 max-w-[calc(100vw-2rem)] gap-1.5 rounded-lg border border-line bg-panel p-4 text-left
		text-sm font-normal text-ink shadow-sm open:grid supports-[position-area:bottom]:inset-auto
		supports-[position-area:bottom]:m-0 supports-[position-area:bottom]:my-1
		supports-[position-area:bottom]:[position-area:bottom_span-left]
		supports-[position-area:bottom]:[position-try-fallbacks:flip-block,flip-inline,flip-block_flip-inline]"
>
	<p class="font-medium">{title}</p>
	{#if typeof body === 'string'}
		{#each body.split('\n') as paragraph, index (index)}
			<p class="text-ink-muted">{paragraph}</p>
		{/each}
	{:else}
		{@render body()}
	{/if}
</div>
