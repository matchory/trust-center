<script lang="ts" module>
	import type { Snippet } from 'svelte';

	export type Help = {
		title: string;
		/** Each line of a text is a paragraph; a snippet is for lists, links and emphasis. */
		body: string | Snippet;
		'data-testid'?: string;
	};

	let pinned: HTMLElement | null = null;
</script>

<script lang="ts">
	import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
	import { anchorPair } from '#lib/anchored.ts';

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
	const anchor = anchorPair(id);
	const OPEN_AFTER = 120;
	const CLOSE_AFTER = 200;

	let trigger: HTMLButtonElement | undefined = $state();
	let panel: HTMLElement | undefined = $state();
	let timer: ReturnType<typeof setTimeout> | undefined;

	const isOpen = () => panel?.matches(':popover-open') ?? false;
	const isPinned = () => pinned !== null && pinned === panel;

	function enter(event: PointerEvent) {
		if (event.pointerType !== 'mouse') return;
		clearTimeout(timer);
		if (isOpen()) return;
		timer = setTimeout(() => {
			// Showing one popover closes the other, and a pinned one closes only when asked to.
			if (!pinned) panel?.showPopover({ source: trigger });
		}, OPEN_AFTER);
	}

	function leave(event: PointerEvent) {
		if (event.pointerType !== 'mouse') return;
		clearTimeout(timer);
		if (!isPinned()) timer = setTimeout(() => panel?.hidePopover(), CLOSE_AFTER);
	}

	function toggle(event: MouseEvent) {
		// `popovertarget` alone would close what hovering has just opened.
		event.preventDefault();
		clearTimeout(timer);
		if (isOpen() && isPinned()) {
			panel?.hidePopover();
			return;
		}
		pinned = panel ?? null;
		if (!isOpen()) panel?.showPopover({ source: trigger });
	}

	$effect(() => {
		const own = panel;
		return () => {
			clearTimeout(timer);
			if (pinned === own) pinned = null;
		};
	});
</script>

<button
	bind:this={trigger}
	type="button"
	popovertarget="{id}-help"
	aria-label="{about}: {title}"
	{@attach anchor.trigger}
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
	{@attach anchor.popover}
	onpointerenter={enter}
	onpointerleave={leave}
	ontoggle={(event) => {
		if (event.newState === 'closed' && isPinned()) pinned = null;
	}}
	data-testid={testId && `${testId}-panel`}
	class="anchored-below w-80 max-w-[calc(100vw-2rem)] gap-1.5 rounded-lg border border-line bg-panel p-4
		text-left text-sm font-normal text-ink shadow-sm open:grid"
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
