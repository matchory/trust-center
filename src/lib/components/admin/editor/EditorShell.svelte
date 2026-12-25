<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import type { Snippet } from 'svelte';
	import { confirmed } from '#lib/admin/confirm.ts';
	import {
		EditorForm,
		editorForm,
		hasEditorForm,
		setEditorForm
	} from '#lib/admin/editor-form.svelte.ts';
	import { removeFormId } from '#lib/admin/translated.ts';
	import ContentStateBadge from '#lib/components/admin/ContentStateBadge.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import SaveBar from './SaveBar.svelte';

	/**
	 * Draws the editor's one form around `main`; a field in `rail` joins it by `form={formId}`. Other
	 * forms go into `below` or `rail`, since forms cannot nest.
	 */
	let {
		title,
		// A local `state` would shadow the `$state` rune.
		state: contentState = null,
		stateDate = '',
		stateLabel = null,
		meta,
		portalHref,
		formId,
		action,
		multipart = false,
		version = null,
		fieldLabels,
		saveLabel,
		saveQuestion = null,
		dirty = $bindable(false),
		saving = true,
		removeTranslation = false,
		main,
		below,
		rail
	}: {
		title: string;
		state?:
			| 'published'
			| 'hidden'
			| 'draft'
			| 'announced'
			| 'scheduled'
			| 'restricted'
			| 'archived'
			| null;
		stateDate?: string;
		stateLabel?: string | null;
		meta: string | null;
		portalHref: string | null;
		formId: string;
		action?: string;
		multipart?: boolean;
		version?: Date | null;
		fieldLabels: Record<string, string>;
		saveLabel: string;
		/** Asked before a save: for one that does more than the person may expect. */
		saveQuestion?: string | null;
		dirty?: boolean;
		/** False where there is nothing to save: without JavaScript the bar is always drawn. */
		saving?: boolean;
		/** Draws the form a language tab's removal posts: forms cannot nest. */
		removeTranslation?: boolean;
		main: Snippet;
		below?: Snippet;
		rail?: Snippet;
	} = $props();

	const editor = hasEditorForm() ? editorForm() : setEditorForm(new EditorForm());
	$effect(() => {
		dirty = editor.dirty;
	});

	let generation = $state(0);
	let heading: HTMLElement;
	let bar = $state<SaveBar>();
	const removing = confirmed();

	// The pressed button goes with the bar, which would drop focus to the page's body.
	const focusHeading = () => heading.focus({ preventScroll: true });

	// Enter in a search or helper field, which posts nothing itself, would save the unfinished form.
	function keepOpen(event: KeyboardEvent) {
		if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.target.name) {
			event.preventDefault();
		}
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

<!-- By address too: a link from one item's editor to another's reuses this component. -->
{#key page.url.pathname}
	{#key generation}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="grid grid-cols-1 items-start gap-6 {rail ? 'lg:grid-cols-[minmax(0,1fr)_20rem]' : ''}"
			onkeydown={keepOpen}
		>
			<div class="grid grid-cols-1 gap-6">
				<form
					bind:this={editor.element}
					id={formId}
					method="POST"
					{action}
					enctype={multipart ? 'multipart/form-data' : undefined}
					data-testid="editor-form"
					use:enhance={(input) => bar!.submit(input)}
					class="grid grid-cols-1 gap-6"
				>
					{#if version}
						<input type="hidden" name="expectedUpdatedAt" value={version.toISOString()} />
					{/if}
					{@render main()}
				</form>
				{#if removeTranslation}
					<form
						id={removeFormId(formId)}
						method="POST"
						action="?/removeTranslation"
						use:enhance={removing}
						hidden
					>
						{#if version}
							<input type="hidden" name="expectedUpdatedAt" value={version.toISOString()} />
						{/if}
					</form>
				{/if}
				{@render below?.()}
			</div>
			{#if rail}<div class="grid grid-cols-1 gap-4">{@render rail()}</div>{/if}
		</div>
	{/key}

	{#if saving}
		<SaveBar
			bind:this={bar}
			{formId}
			{version}
			{fieldLabels}
			{saveLabel}
			question={saveQuestion}
			ondiscard={() => {
				generation++;
			}}
			{focusHeading}
		/>
	{/if}
{/key}
