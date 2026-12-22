<script lang="ts">
	import { ExternalLink } from '@lucide/svelte';
	import { tick, type Snippet } from 'svelte';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import SaveBar from './SaveBar.svelte';

	/**
	 * One content item's editor (spec "The editor"): the header, the writing
	 * area beside the rail, and the one save bar. The page owns its `<form>` and
	 * passes its id; inputs in the rail join it by their `form` attribute, since
	 * the rail's own forms (publish, delete) cannot nest inside it.
	 *
	 * **The page form must use `use:enhance={guardSubmit}` or `guarded(...)`.**
	 * The save bar learns that a save succeeded from `submitGuard`; a form that
	 * bypasses it keeps the bar showing after its save, and its redirect would
	 * meet the leave prompt.
	 */
	let {
		title,
		// Renamed here only: a local `state` would shadow the `$state` rune.
		state: contentState = null,
		stateDate = '',
		stateLabel = null,
		meta,
		portalHref,
		formId,
		fieldLabels,
		saveLabel,
		dirty = $bindable(false),
		saving = true,
		main,
		rail
	}: {
		title: string;
		/**
		 * Absent for a type with no published state of its own (a category, a
		 * group): a chip there would claim one.
		 */
		state?:
			| 'published'
			| 'hidden'
			| 'draft'
			| 'announced'
			| 'scheduled'
			| 'restricted'
			| 'archived'
			| null;
		/** The day an `announced` item starts, or a `scheduled` one appears, already formatted. */
		stateDate?: string;
		/** The chip's words where the type has its own for the state (`ContentStateBadge`). */
		stateLabel?: string | null;
		meta: string | null;
		/** The item on the portal; null while it is unpublished, as there is no preview. */
		portalHref: string | null;
		formId: string;
		fieldLabels: Record<string, string>;
		saveLabel: string;
		dirty?: boolean;
		/**
		 * False where nothing on the page is the save bar's to save (a published
		 * agreement version): without JavaScript the bar is always drawn, and a
		 * save of nothing would still be a submission.
		 */
		saving?: boolean;
		main: Snippet;
		rail: Snippet;
	} = $props();

	// Discard remounts both columns, so every input is drawn again from the
	// page's data — the one way back that holds after a save, too.
	let generation = $state(0);
	let heading: HTMLElement;

	// The button pressed goes with the bar, which would drop focus to the page's
	// body. The heading names what was put back, and the next Tab enters the
	// editor from its start; without scrolling, so a long page stays where it was.
	async function discard() {
		generation++;
		await tick();
		heading.focus({ preventScroll: true });
	}
</script>

<header class="mb-8 grid gap-2">
	<div class="flex flex-wrap items-start gap-3">
		<h1
			bind:this={heading}
			tabindex="-1"
			class="min-w-0 grow basis-60 text-2xl wrap-anywhere hyphens-auto text-ink"
		>
			{title}
		</h1>
		{#if portalHref}
			<Button href={portalHref} target="_blank" rel="noreferrer" size="sm">
				{m.admin_view_on_portal()}
				<ExternalLink size={14} aria-hidden="true" />
			</Button>
		{/if}
	</div>
	<div class="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
		{#if contentState}
			<ContentStateBadge
				state={contentState}
				date={stateDate}
				label={stateLabel}
				data-testid="editor-state"
			/>
		{/if}
		{#if meta}<span>{meta}</span>{/if}
	</div>
</header>

{#key generation}
	<div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
		<div class="grid grid-cols-1 gap-6">{@render main()}</div>
		<div class="grid grid-cols-1 gap-4">{@render rail()}</div>
	</div>
{/key}

{#if saving}
	<SaveBar {formId} {fieldLabels} {saveLabel} bind:dirty ondiscard={discard} />
{/if}
